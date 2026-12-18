import { createHash } from "node:crypto";

import {
  archiveVideoIntervalContainsV1,
  computeSegmentFrameCountV1,
  normalizeArchiveVideoIntervalV1,
  type ArchiveVideoIntervalV1,
  normalizeDocumentaryGraphicV1,
  normalizeDocumentaryShotMotionV1,
  officialSegmentRenderPolicyV1,
  officialVideoRenderProfileV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  selectSegmentMovementV1,
  type DocumentaryGraphicV1,
  type DocumentaryShotMotionV1,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
  type SegmentMovementKind,
} from "@mediapilot/domain";

export const segmentRenderErrorCodes = Object.freeze([
  "SEGMENT_RENDER_EVIDENCE_INVALID", "SEGMENT_RENDER_IDENTITY_MISMATCH", "SEGMENT_RENDER_INPUT_INVALID",
  "SEGMENT_RENDER_PROCESS_UNAVAILABLE", "SEGMENT_RENDER_PROCESS_TIMEOUT", "SEGMENT_RENDER_PROCESS_CANCELLED",
  "SEGMENT_RENDER_PROCESS_FAILED", "SEGMENT_RENDER_CODEC_UNAVAILABLE", "SEGMENT_RENDER_OUTPUT_INVALID",
  "SEGMENT_RENDER_RESULT_UNCERTAIN",
] as const);
export type SegmentRenderErrorCode = (typeof segmentRenderErrorCodes)[number];
export type SegmentRenderErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";

export class SegmentRenderError extends Error {
  public constructor(public readonly code: SegmentRenderErrorCode, public readonly classification: SegmentRenderErrorClassification, message: string, public readonly cause?: unknown) {
    super(message); this.name = "SegmentRenderError";
  }
}

export interface VideoFfmpegRuntimeProofV1 {
  readonly schemaVersion: "video-ffmpeg-runtime-proof.v1";
  readonly runtimeVersion: string; readonly ffmpegVersion: string; readonly ffprobeVersion: string;
  readonly imageReference: string; readonly imageDigest: string; readonly platform: "linux"; readonly architecture: "amd64";
  readonly capabilities: readonly string[]; readonly capabilitiesHash: string; readonly reportHash: string;
}

export interface SegmentRenderRequestV1 {
  readonly schemaVersion: "segment-render-request.v1";
  readonly workspaceId: string; readonly channelProfileId: string; readonly storyId: string; readonly renderPlanId: string; readonly productionRunId: string;
  readonly freezeIdentity: string; readonly freezeContentHash: string; readonly validationReportContentHash: string;
  readonly sourceRenderPlanContentHash: string; readonly frozenRenderPlanContentHash: string;
  readonly scene: Readonly<{ readonly sceneId: string; readonly position: number; readonly startMs: number; readonly endMs: number; readonly durationMs: number; readonly frameCount: number; readonly layoutId: string | null }>;
  readonly source: Readonly<{
    readonly kind: "ASSET"; readonly fileName: string; readonly mediaType: "image/jpeg" | "image/png" | "image/webp" | "video/mp4";
    readonly assetId: string; readonly assetVersionId: string; readonly assetSha256: string; readonly rightsDecisionId: string; readonly rightsDecisionHash: string;
    readonly derivativeIdentity: string | null; readonly derivativeContentHash: string | null; readonly parentAssetVersionId: string | null; readonly parentAssetSha256: string | null;
  }> | Readonly<{ readonly kind: "TEMPLATE_ONLY"; readonly reasonCode: "NO_ELIGIBLE_ASSET" }>;
  readonly storyboard?: SegmentStoryboardV1;
  readonly movement: SegmentMovementKind;
  readonly templateVersionId: string; readonly templateVersion: string; readonly templateContentHash: string;
  readonly varietyPolicyVersion: string; readonly varietyPolicyHash: string; readonly varietyReportContentHash: string;
  readonly renderProfileVersion: string; readonly renderProfileContentHash: string; readonly segmentPolicyVersion: string; readonly segmentPolicyContentHash: string;
  readonly runtime: VideoFfmpegRuntimeProofV1; readonly renderIdentity: string;
}

export interface SegmentMediaProbeV1 {
  readonly codecName: "h264"; readonly profile: "High"; readonly level: 40; readonly pixelFormat: "yuv420p";
  readonly width: 1920; readonly height: 1080; readonly frameRate: "30/1"; readonly timeBase: "1/90000";
  readonly frameCount: number; readonly durationMs: number; readonly audioStreamCount: 0;
}
export interface SegmentManifestV1 {
  readonly schemaVersion: "segment-manifest.v1"; readonly renderIdentity: string; readonly requestContentHash: string;
  readonly outputSha256: string; readonly outputBytes: number; readonly media: SegmentMediaProbeV1; readonly runtimeReportHash: string; readonly contentHash: string;
  readonly reusedFrom?: SegmentReuseOriginV1;
}
export interface SegmentReuseOriginV1 {
  readonly schemaVersion: "segment-reuse-origin.v1";
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly renderIdentity: string;
  readonly manifestContentHash: string;
  readonly cacheIdentity: string;
}
export interface SegmentRenderResultV1 { readonly schemaVersion: "segment-render-result.v1"; readonly renderIdentity: string; readonly manifest: SegmentManifestV1 }
export interface SegmentRendererExecutionV1 { readonly bytes: Uint8Array; readonly media: SegmentMediaProbeV1 }
type SegmentAssetSource = Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>;
interface SegmentStoryboardV1 {
  readonly layout: "SUCCESSIVE_SHOTS" | "PANELS_SIMULTANEOUS";
  readonly shots: readonly Readonly<{
    usageSlot: string;
    durationMs: number;
    cropNormalizedXYWH: readonly [number, number, number, number];
    motion?: DocumentaryShotMotionV1;
    videoInterval?: ArchiveVideoIntervalV1;
    scaleLabel: string | null;
    attribution: string;
    source: SegmentAssetSource;
  }>[];
  readonly manufactureDisclaimer: string | null;
  readonly graphic?: DocumentaryGraphicV1;
  readonly photoTransition?: "FADE_THROUGH_BLACK";
}
export interface ArchiveVideoRenderAuthorityV1 {
  readonly authorizedInterval: ArchiveVideoIntervalV1;
  readonly rightsEvidenceSha256: string;
}
type SegmentInputAsset = Readonly<{ fileName: string; mediaType: SegmentAssetSource["mediaType"]; bytes: Uint8Array;
  archiveVideo?: ArchiveVideoRenderAuthorityV1 }>;
export interface SegmentRenderer { render(input: Readonly<{ readonly request: SegmentRenderRequestV1; readonly sourceBytes: Uint8Array | null; readonly storyboardSourceBytes?: readonly Uint8Array[]; readonly signal?: AbortSignal }>): Promise<SegmentRendererExecutionV1> }
export interface RenderSegmentInput {
  readonly freeze: RenderPlanFreezeV1; readonly validationReport: RenderPlanValidationReportV1; readonly sceneId: string; readonly runtime: VideoFfmpegRuntimeProofV1;
  readonly asset?: SegmentInputAsset;
  readonly storyboardAssets?: readonly Readonly<SegmentInputAsset & { usageSlot: string; attribution: string }>[];
  readonly signal?: AbortSignal;
}
export interface RenderedSegmentV1 { readonly bytes: Uint8Array; readonly result: SegmentRenderResultV1 }

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
function failure(code: SegmentRenderErrorCode, classification: SegmentRenderErrorClassification, message: string, cause?: unknown): never { throw new SegmentRenderError(code, classification, message, cause); }
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Canonical render values must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
function hash(value: Canonical | Uint8Array): string { const digest = createHash("sha256"); return digest.update(value instanceof Uint8Array ? value : canonical(value)).digest("hex"); }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function assertSafeJson(value: unknown, field: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") { if (!Number.isFinite(value)) failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must contain finite numbers.`); return; }
  if (typeof value !== "object") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must be JSON data.`);
  const prototype = Object.getPrototypeOf(value); if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} has a foreign prototype.`);
  const keys = Reflect.ownKeys(value); const descriptors = Object.getOwnPropertyDescriptors(value);
  if (keys.some((key) => typeof key !== "string")) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} contains symbol properties.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) { const descriptor = descriptors[key]; if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} contains accessors or hidden properties.`); assertSafeJson(descriptor.value, `${field}.${key}`); }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} arrays must be dense.`);
}
function exactKeys(value: unknown, expected: readonly string[], field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must be an object.`);
  const actual = Object.keys(value).sort(compare); const wanted = [...expected].sort(compare);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} properties are invalid.`);
  return value as Record<string, unknown>;
}
function boundedText(value: unknown, field: string, maximum = 256): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must be canonical bounded text.`);
  return value;
}
function sha256(value: unknown, field: string): string { return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must be a lowercase SHA-256.`); }
function segmentFrameCount(durationMs: number, startMs = 0): number {
  try {
    return computeSegmentFrameCountV1(
      durationMs,
      officialVideoRenderProfileV1,
      startMs,
    );
  } catch (error) {
    return failure(
      "SEGMENT_RENDER_INPUT_INVALID",
      "PERMANENT",
      "Segment duration is outside the published render policy.",
      error,
    );
  }
}

export function rehydrateVideoFfmpegRuntimeProofV1(value: unknown): VideoFfmpegRuntimeProofV1 {
  assertSafeJson(value, "VideoFfmpegRuntimeProofV1");
  const root = exactKeys(value, ["schemaVersion", "runtimeVersion", "ffmpegVersion", "ffprobeVersion", "imageReference", "imageDigest", "platform", "architecture", "capabilities", "capabilitiesHash", "reportHash"], "VideoFfmpegRuntimeProofV1");
  if (!Array.isArray(root.capabilities)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "FFmpeg runtime capabilities are invalid.");
  const capabilities = root.capabilities.map((item) => boundedText(item, "Runtime capability", 64));
  if (root.schemaVersion !== "video-ffmpeg-runtime-proof.v1" || root.platform !== "linux" || root.architecture !== "amd64" || capabilities.length < 1 || capabilities.length > 32 || new Set(capabilities).size !== capabilities.length || capabilities.some((item, index) => index > 0 && item <= capabilities[index - 1]!)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "FFmpeg runtime proof is invalid.");
  const imageDigest = sha256(root.imageDigest, "Runtime image digest");
  const normalized: VideoFfmpegRuntimeProofV1 = freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: boundedText(root.runtimeVersion, "Runtime version", 64), ffmpegVersion: boundedText(root.ffmpegVersion, "FFmpeg version", 128), ffprobeVersion: boundedText(root.ffprobeVersion, "ffprobe version", 128), imageReference: boundedText(root.imageReference, "Runtime image reference", 256), imageDigest, platform: "linux", architecture: "amd64", capabilities: freeze(capabilities), capabilitiesHash: sha256(root.capabilitiesHash, "Runtime capabilities hash"), reportHash: sha256(root.reportHash, "Runtime report hash") });
  if (!normalized.imageReference.endsWith(`@sha256:${imageDigest}`)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Runtime image reference and digest do not match.");
  if (hash(normalized.capabilities as unknown as Canonical) !== normalized.capabilitiesHash) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Runtime capabilities hash is invalid.");
  return normalized;
}

const mediaExtensions = Object.freeze({ "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "image/webp": [".webp"], "video/mp4": [".mp4"] } as const);
function safeFileName(fileName: string, mediaType: keyof typeof mediaExtensions): string {
  const value = boundedText(fileName, "Asset fileName", 128);
  if (!Object.hasOwn(mediaExtensions, mediaType)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset media type is not allowlisted.");
  if (value.includes("/") || value.includes("\\") || value === "." || value === ".." || /^[a-zA-Z]:/u.test(value)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset fileName must be a canonical leaf name.");
  if (!mediaExtensions[mediaType].some((extension) => value.toLowerCase().endsWith(extension))) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset extension does not match its allowlisted media type.");
  return value;
}
export function renderPlanFreezeMatchesPassReportV1(freezeEvidence: RenderPlanFreezeV1, report: RenderPlanValidationReportV1): boolean {
  const dimensions: Array<readonly [unknown, unknown]> = [[report.workspaceId, freezeEvidence.workspaceId], [report.channelProfileId, freezeEvidence.channelProfileId], [report.storyId, freezeEvidence.storyId], [report.renderPlanId, freezeEvidence.renderPlanId], [report.productionRunId, freezeEvidence.productionRunId], [report.renderPlanVersionNumber, freezeEvidence.renderPlanVersionNumber], [report.freezeIdentity, freezeEvidence.freezeIdentity], [report.freezeContentHash, freezeEvidence.freezeContentHash], [report.sourceRenderPlanContentHash, freezeEvidence.sourceRenderPlanContentHash], [report.frozenRenderPlanContentHash, freezeEvidence.frozenRenderPlanContentHash], [report.varietyReportContentHash, freezeEvidence.varietyReportContentHash]];
  return report.verdict === "PASS" && report.summary.errors === 0 && !dimensions.some(([left, right]) => left !== right);
}

function matchingEvidence(freezeEvidence: RenderPlanFreezeV1, report: RenderPlanValidationReportV1): void {
  if (!renderPlanFreezeMatchesPassReportV1(freezeEvidence, report)) return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Rendering requires an exact PASS report for the immutable freeze.");
}

const requestKeys = ["schemaVersion", "workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId", "freezeIdentity", "freezeContentHash", "validationReportContentHash", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash", "scene", "source", "movement", "templateVersionId", "templateVersion", "templateContentHash", "varietyPolicyVersion", "varietyPolicyHash", "varietyReportContentHash", "renderProfileVersion", "renderProfileContentHash", "segmentPolicyVersion", "segmentPolicyContentHash", "runtime", "renderIdentity"] as const;
const assetSourceKeys = ["kind", "fileName", "mediaType", "assetId", "assetVersionId", "assetSha256", "rightsDecisionId", "rightsDecisionHash", "derivativeIdentity", "derivativeContentHash", "parentAssetVersionId", "parentAssetSha256"] as const;

function validateAssetSource(raw: Record<string, unknown>): void {
  if (raw.kind !== "ASSET" || !Object.hasOwn(mediaExtensions, raw.mediaType as PropertyKey)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset media type is not allowlisted.");
  safeFileName(raw.fileName as string, raw.mediaType as keyof typeof mediaExtensions);
  for (const [field, candidate] of [["assetId", raw.assetId], ["assetVersionId", raw.assetVersionId], ["rightsDecisionId", raw.rightsDecisionId]] as const) boundedText(candidate, field);
  for (const [field, candidate] of [["assetSha256", raw.assetSha256], ["rightsDecisionHash", raw.rightsDecisionHash]] as const) sha256(candidate, field);
  const derivativeValues = [raw.derivativeIdentity, raw.derivativeContentHash, raw.parentAssetVersionId, raw.parentAssetSha256];
  if (!derivativeValues.every((candidate) => candidate === null) && !derivativeValues.every((candidate) => candidate !== null)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Derivative parentage must be complete or absent.");
  if (raw.derivativeIdentity !== null) { boundedText(raw.derivativeIdentity, "derivativeIdentity"); boundedText(raw.parentAssetVersionId, "parentAssetVersionId"); sha256(raw.derivativeContentHash, "derivativeContentHash"); sha256(raw.parentAssetSha256, "parentAssetSha256"); }
}

function validateStoryboard(value: unknown, source: Record<string, unknown>): void {
  const hasGraphic = value !== null && typeof value === "object" && Object.hasOwn(value, "graphic");
  const hasPhotoTransition = value !== null && typeof value === "object" && Object.hasOwn(value, "photoTransition");
  const raw = exactKeys(value, ["layout", "shots", "manufactureDisclaimer", ...(hasGraphic ? ["graphic"] : []),
    ...(hasPhotoTransition ? ["photoTransition"] : [])], "Segment storyboard");
  if (hasGraphic) {
    try { normalizeDocumentaryGraphicV1(raw.graphic); }
    catch (error) { return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard documentary graphic is invalid.", error); }
  }
  const invalid = () => failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard render inputs must match the exact ordered shots and layout.");
  if (source.kind !== "ASSET" || !Array.isArray(raw.shots) || raw.shots.length < 1 || raw.shots.length > 12 ||
      (raw.layout !== "SUCCESSIVE_SHOTS" && raw.layout !== "PANELS_SIMULTANEOUS") ||
      (raw.layout === "PANELS_SIMULTANEOUS" && (raw.shots.length < 2 || raw.shots.length > 3))) return invalid();
  if (hasPhotoTransition && (raw.photoTransition !== "FADE_THROUGH_BLACK" || raw.layout !== "SUCCESSIVE_SHOTS" || raw.shots.length < 2)) return invalid();
  if (raw.manufactureDisclaimer !== null) boundedText(raw.manufactureDisclaimer, "manufactureDisclaimer", 512);
  let panelDuration: unknown;
  for (const [index, value] of raw.shots.entries()) {
    const hasMotion = value !== null && typeof value === "object" && Object.hasOwn(value, "motion");
    const hasVideo = value !== null && typeof value === "object" && Object.hasOwn(value, "videoInterval");
    const shot = exactKeys(value, ["usageSlot", "durationMs", "cropNormalizedXYWH", "scaleLabel", "attribution", "source",
      ...(hasMotion ? ["motion"] : []), ...(hasVideo ? ["videoInterval"] : [])], "Segment storyboard shot");
    if (index === 0) panelDuration = shot.durationMs;
    if (hasMotion) {
      try { normalizeDocumentaryShotMotionV1(shot.motion); }
      catch (error) { return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard camera motion is invalid.", error); }
    }
    const crop = shot.cropNormalizedXYWH;
    if (shot.usageSlot !== (index === 0 ? "primary" : "shot-" + (index + 1)) ||
        !Number.isSafeInteger(shot.durationMs) || (shot.durationMs as number) <= 0 || (shot.durationMs as number) > 600_000 ||
        (raw.layout === "PANELS_SIMULTANEOUS" && shot.durationMs !== panelDuration) ||
        !Array.isArray(crop) || crop.length !== 4 || crop.some((coordinate) => typeof coordinate !== "number" || coordinate < 0 || coordinate > 1) ||
        crop[2] <= 0 || crop[3] <= 0 || crop[0] + crop[2] > 1 + Number.EPSILON || crop[1] + crop[3] > 1 + Number.EPSILON) return invalid();
    boundedText(shot.attribution, "attribution", 512);
    if (shot.scaleLabel !== null) boundedText(shot.scaleLabel, "scaleLabel", 120);
    const shotSource = exactKeys(shot.source, assetSourceKeys, "Segment storyboard asset");
    validateAssetSource(shotSource);
    if (hasVideo !== (shotSource.mediaType === "video/mp4")) return invalid();
    if (hasVideo) {
      try {
        const interval = normalizeArchiveVideoIntervalV1(shot.videoInterval);
        if (raw.layout !== "SUCCESSIVE_SHOTS" || hasMotion || hasPhotoTransition || interval.endMs - interval.startMs !== shot.durationMs) return invalid();
      } catch (error) {
        return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard archive video interval is invalid.", error);
      }
    }
    if (!/^shot-\d+\.(?:jpg|png|webp|mp4)$/u.test(shotSource.fileName as string) ||
        (shotSource.fileName as string).split(".")[0] !== "shot-" + (index + 1) || shotSource.derivativeIdentity !== null) return invalid();
    if (index === 0 && canonical(shotSource as Canonical) !== canonical(source as Canonical)) return invalid();
  }
}

export function computeSegmentRenderIdentityV1(value: Omit<SegmentRenderRequestV1, "renderIdentity">): string {
  assertSafeJson(value, "SegmentRenderIdentityV1");
  return `segment-render.v1:${hash(value as unknown as Canonical)}`;
}

export function rehydrateSegmentRenderRequestV1(value: unknown): SegmentRenderRequestV1 {
  assertSafeJson(value, "SegmentRenderRequestV1");
  const root = exactKeys(value, value !== null && typeof value === "object" && Object.hasOwn(value, "storyboard") ? [...requestKeys, "storyboard"] : requestKeys, "SegmentRenderRequestV1");
  const scene = exactKeys(root.scene, ["sceneId", "position", "startMs", "endMs", "durationMs", "frameCount", "layoutId"], "SegmentRenderRequestV1 scene");
  const sourceCandidate = exactKeys(root.source, root.source !== null && typeof root.source === "object" && !Array.isArray(root.source) && (root.source as Record<string, unknown>).kind === "ASSET" ? assetSourceKeys : ["kind", "reasonCode"], "SegmentRenderRequestV1 source");
  const sourceRoot = sourceCandidate;
  const position = scene.position; const startMs = scene.startMs; const endMs = scene.endMs; const durationMs = scene.durationMs; const frameCount = scene.frameCount;
  if (root.schemaVersion !== "segment-render-request.v1" || !Number.isSafeInteger(position) || (position as number) < 1 || !Number.isSafeInteger(startMs) || (startMs as number) < 0 || !Number.isSafeInteger(endMs) || !Number.isSafeInteger(durationMs) || (durationMs as number) !== (endMs as number) - (startMs as number) || !Number.isSafeInteger(frameCount) || frameCount !== segmentFrameCount(durationMs as number, startMs as number) || root.renderProfileVersion !== officialVideoRenderProfileV1.profileVersion || root.renderProfileContentHash !== officialVideoRenderProfileV1.contentHash || root.segmentPolicyVersion !== officialSegmentRenderPolicyV1.policyVersion || root.segmentPolicyContentHash !== officialSegmentRenderPolicyV1.contentHash) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "SegmentRenderRequestV1 header, scene, or policy evidence is invalid.");
  for (const [field, candidate] of [["workspaceId", root.workspaceId], ["channelProfileId", root.channelProfileId], ["storyId", root.storyId], ["renderPlanId", root.renderPlanId], ["productionRunId", root.productionRunId], ["freezeIdentity", root.freezeIdentity], ["sceneId", scene.sceneId], ["templateVersionId", root.templateVersionId], ["templateVersion", root.templateVersion], ["varietyPolicyVersion", root.varietyPolicyVersion]] as const) boundedText(candidate, field);
  for (const [field, candidate] of [["freezeContentHash", root.freezeContentHash], ["validationReportContentHash", root.validationReportContentHash], ["sourceRenderPlanContentHash", root.sourceRenderPlanContentHash], ["frozenRenderPlanContentHash", root.frozenRenderPlanContentHash], ["templateContentHash", root.templateContentHash], ["varietyPolicyHash", root.varietyPolicyHash], ["varietyReportContentHash", root.varietyReportContentHash]] as const) sha256(candidate, field);
  if (scene.layoutId !== null) boundedText(scene.layoutId, "layoutId");
  if (sourceRoot.kind === "ASSET") {
    validateAssetSource(sourceRoot);
  } else if (sourceRoot.kind !== "TEMPLATE_ONLY" || sourceRoot.reasonCode !== "NO_ELIGIBLE_ASSET") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "SegmentRenderRequestV1 source is invalid.");
  const storyboard = Object.hasOwn(root, "storyboard");
  if (storyboard) validateStoryboard(root.storyboard, sourceRoot);
  else if (sourceRoot.mediaType === "video/mp4") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Archive video requires an exact storyboard shot.");
  if (root.movement !== (storyboard ? "STATIC" : selectSegmentMovementV1({ scenePosition: position as number, templateOnly: sourceRoot.kind === "TEMPLATE_ONLY" }))) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Segment movement does not match the published policy.");
  rehydrateVideoFfmpegRuntimeProofV1(root.runtime);
  const normalized = JSON.parse(canonical(value as Canonical)) as SegmentRenderRequestV1;
  const { renderIdentity, ...payload } = normalized;
  if (renderIdentity !== computeSegmentRenderIdentityV1(payload)) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "SegmentRenderRequestV1 identity is invalid.");
  return freeze(normalized);
}

export function createSegmentRenderRequestV1(input: RenderSegmentInput): Readonly<{ readonly request: SegmentRenderRequestV1; readonly sourceBytes: Uint8Array | null; readonly storyboardSourceBytes?: readonly Uint8Array[] }> {
  let freezeEvidence: RenderPlanFreezeV1; let report: RenderPlanValidationReportV1;
  try { freezeEvidence = rehydrateRenderPlanFreezeV1(input.freeze); report = rehydrateRenderPlanValidationReportV1(input.validationReport); }
  catch (error) { return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "RenderPlan freeze or validation report is not canonical.", error); }
  matchingEvidence(freezeEvidence, report);
  const scene = freezeEvidence.frozenRenderPlan.scenes.find((candidate) => candidate.sceneId === input.sceneId);
  const selection = freezeEvidence.sceneSelections.find((candidate) => candidate.sceneId === input.sceneId);
  if (scene === undefined || selection === undefined) return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Scene does not belong to the validated freeze.");
  const frameCount = segmentFrameCount(scene.durationMs, scene.startMs); const normalizedRuntime = rehydrateVideoFfmpegRuntimeProofV1(input.runtime);
  let source: SegmentRenderRequestV1["source"]; let sourceBytes: Uint8Array | null;
  let storyboard: SegmentStoryboardV1 | undefined; let storyboardSourceBytes: readonly Uint8Array[] | undefined;
  if (scene.storyboard !== undefined) {
    const suppliedAssets = input.storyboardAssets;
    if (selection.outcome !== "ASSET" || input.asset !== undefined || suppliedAssets === undefined || suppliedAssets.length !== scene.storyboard.shots.length) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "The approved storyboard requires all exact visual inputs.");
    if (suppliedAssets.reduce((total, asset) => total + asset.bytes.byteLength, 0) > officialSegmentRenderPolicyV1.bounds.maximumInputBytes) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard media bytes exceed the bounded scene input.");
    const shots = scene.storyboard.shots.map((shot, index) => {
      const physical = suppliedAssets[index]!;
      const asset = freezeEvidence.assets.find((candidate) => candidate.sceneId === scene.sceneId && candidate.usageSlot === shot.usageSlot);
      if (asset === undefined || physical.usageSlot !== shot.usageSlot || physical.attribution !== shot.attribution || asset.derivative !== null ||
          !(physical.bytes instanceof Uint8Array) || physical.bytes.byteLength < 1 || physical.bytes.byteLength > officialSegmentRenderPolicyV1.bounds.maximumInputBytes || hash(physical.bytes) !== asset.assetSha256) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "A storyboard shot is missing its exact bounded asset bytes.");
      if ((shot.videoInterval !== undefined) !== (physical.mediaType === "video/mp4") ||
          (shot.videoInterval !== undefined) !== (physical.archiveVideo !== undefined)) {
        return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "The archive video bytes and interval must bind the same storyboard shot.");
      }
      if (shot.videoInterval !== undefined) {
        const authority = physical.archiveVideo!;
        if (!archiveVideoIntervalContainsV1(normalizeArchiveVideoIntervalV1(authority.authorizedInterval), shot.videoInterval) ||
            !asset.rightsDecision.useContext.attributionApplied ||
            !asset.rightsDecision.evidenceRefs.some((entry) => entry.contentHash === authority.rightsEvidenceSha256 && entry.status === "VERIFIED")) {
          return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Archive video interval is outside the exact frozen RightsDecision evidence.");
        }
      }
      if (!asset.rightsDecision.useContext.transformations.includes("RESIZE") ||
          ((shot.motion !== undefined || shot.cropNormalizedXYWH.some((coordinate, index) => coordinate !== [0, 0, 1, 1][index])) &&
            !asset.rightsDecision.useContext.transformations.includes("CROP"))) return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Storyboard framing is outside the exact frozen RightsDecision transformations.");
      if (scene.storyboard?.photoTransition === "FADE_THROUGH_BLACK" &&
          !asset.rightsDecision.useContext.transformations.includes("FADE_THROUGH_BLACK")) {
        return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Photo transition is outside the exact frozen RightsDecision transformations.");
      }
      return freeze({ ...shot, source: freeze({
        kind: "ASSET" as const, fileName: safeFileName(physical.fileName, physical.mediaType), mediaType: physical.mediaType,
        assetId: asset.assetId, assetVersionId: asset.assetVersionId, assetSha256: asset.assetSha256,
        rightsDecisionId: asset.rightsDecision.decisionId, rightsDecisionHash: asset.rightsDecision.decisionHash,
        derivativeIdentity: null, derivativeContentHash: null, parentAssetVersionId: null, parentAssetSha256: null,
      }) });
    });
    storyboard = freeze({ ...scene.storyboard, shots });
    source = shots[0]!.source;
    validateStoryboard(storyboard, source);
    storyboardSourceBytes = Object.freeze(suppliedAssets.map((asset) => Uint8Array.from(asset.bytes)));
    sourceBytes = storyboardSourceBytes[0]!;
  } else if (input.storyboardAssets !== undefined || input.asset?.mediaType === "video/mp4" || input.asset?.archiveVideo !== undefined) {
    return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard assets require a frozen storyboard scene.");
  } else if (selection.outcome === "TEMPLATE_ONLY") {
    if (input.asset !== undefined || selection.reasonCode !== "NO_ELIGIBLE_ASSET") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "TEMPLATE_ONLY must not receive an asset.");
    source = freeze({ kind: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const }); sourceBytes = null;
  } else {
    if (input.asset === undefined || !(input.asset.bytes instanceof Uint8Array) || input.asset.bytes.byteLength < 1 || input.asset.bytes.byteLength > officialSegmentRenderPolicyV1.bounds.maximumInputBytes || hash(input.asset.bytes) !== selection.asset?.assetSha256) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "ASSET requires exact bounded bytes matching the frozen hash.");
    const asset = freezeEvidence.assets.find((candidate) => candidate.sceneId === scene.sceneId && candidate.assetVersionId === selection.asset?.assetVersionId);
    if (asset === undefined || selection.asset === null || asset.assetSha256 !== selection.asset.assetSha256 || asset.assetId !== selection.asset.assetId || asset.rightsDecision.decisionId !== selection.asset.rightsDecisionId || asset.rightsDecision.decisionHash !== selection.asset.rightsDecisionHash) return failure("SEGMENT_RENDER_EVIDENCE_INVALID", "PERMANENT", "Frozen asset evidence does not match the scene selection.");
    const derivative = asset.derivative;
    source = freeze({ kind: "ASSET" as const, fileName: safeFileName(input.asset.fileName, input.asset.mediaType), mediaType: input.asset.mediaType, assetId: selection.asset.assetId, assetVersionId: selection.asset.assetVersionId, assetSha256: selection.asset.assetSha256, rightsDecisionId: selection.asset.rightsDecisionId, rightsDecisionHash: selection.asset.rightsDecisionHash, derivativeIdentity: derivative?.derivativeIdentity ?? null, derivativeContentHash: derivative?.contentHash ?? null, parentAssetVersionId: derivative?.parentAssetVersionId ?? null, parentAssetSha256: derivative?.parentAssetSha256 ?? null });
    sourceBytes = Uint8Array.from(input.asset.bytes);
  }
  const movement = storyboard === undefined ? selectSegmentMovementV1({ scenePosition: scene.position, templateOnly: source.kind === "TEMPLATE_ONLY" }) : "STATIC" as const;
  const payload = freeze({ schemaVersion: "segment-render-request.v1" as const, workspaceId: freezeEvidence.workspaceId, channelProfileId: freezeEvidence.channelProfileId, storyId: freezeEvidence.storyId, renderPlanId: freezeEvidence.renderPlanId, productionRunId: freezeEvidence.productionRunId, freezeIdentity: freezeEvidence.freezeIdentity, freezeContentHash: freezeEvidence.freezeContentHash, validationReportContentHash: report.contentHash, sourceRenderPlanContentHash: freezeEvidence.sourceRenderPlanContentHash, frozenRenderPlanContentHash: freezeEvidence.frozenRenderPlanContentHash, scene: freeze({ sceneId: scene.sceneId, position: scene.position, startMs: scene.startMs, endMs: scene.endMs, durationMs: scene.durationMs, frameCount, layoutId: scene.layoutId }), source, movement, templateVersionId: freezeEvidence.frozenRenderPlan.templateVersion.templateVersionId, templateVersion: freezeEvidence.frozenRenderPlan.templateVersion.templateVersion, templateContentHash: freezeEvidence.frozenRenderPlan.templateVersion.contentHash, varietyPolicyVersion: freezeEvidence.frozenRenderPlan.varietyPolicy.policyVersion, varietyPolicyHash: freezeEvidence.frozenRenderPlan.varietyPolicy.policyHash, varietyReportContentHash: freezeEvidence.varietyReportContentHash, renderProfileVersion: officialVideoRenderProfileV1.profileVersion, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, segmentPolicyVersion: officialSegmentRenderPolicyV1.policyVersion, segmentPolicyContentHash: officialSegmentRenderPolicyV1.contentHash, runtime: normalizedRuntime });
  const exactPayload = storyboard === undefined ? payload : { ...payload, storyboard };
  return freeze({ request: freeze({ ...exactPayload, renderIdentity: computeSegmentRenderIdentityV1(exactPayload) }), sourceBytes, ...(storyboardSourceBytes === undefined ? {} : { storyboardSourceBytes }) });
}

function validateMedia(media: SegmentMediaProbeV1, expectedFrames: number): SegmentMediaProbeV1 {
  const expectedDuration = Math.round(expectedFrames * 1_000 / 30);
  const minimumFrames = segmentFrameCount(officialSegmentRenderPolicyV1.bounds.minimumDurationMs); const maximumFrames = segmentFrameCount(officialSegmentRenderPolicyV1.bounds.maximumDurationMs);
  if (!Number.isSafeInteger(expectedFrames) || expectedFrames < minimumFrames || expectedFrames > maximumFrames || media.codecName !== "h264" || media.profile !== "High" || media.level !== 40 || media.pixelFormat !== "yuv420p" || media.width !== 1920 || media.height !== 1080 || media.frameRate !== "30/1" || media.timeBase !== "1/90000" || media.frameCount !== expectedFrames || media.audioStreamCount !== 0 || !Number.isSafeInteger(media.durationMs) || Math.abs(media.durationMs - expectedDuration) > 34) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe evidence does not conform to the published video profile.");
  return freeze({ ...media });
}
function parseReuseOrigin(value: unknown): SegmentReuseOriginV1 {
  const origin = exactKeys(value, ["schemaVersion", "freezeIdentity", "freezeContentHash", "renderIdentity", "manifestContentHash", "cacheIdentity"], "Segment reuse origin");
  if (
    origin.schemaVersion !== "segment-reuse-origin.v1" ||
    typeof origin.renderIdentity !== "string" || !/^segment-render\.v1:[0-9a-f]{64}$/u.test(origin.renderIdentity) ||
    typeof origin.cacheIdentity !== "string" || !/^segment-cache\.v1:[0-9a-f]{64}$/u.test(origin.cacheIdentity)
  ) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "Segment reuse origin is not canonical.");
  return freeze({
    schemaVersion: origin.schemaVersion,
    freezeIdentity: sha256(origin.freezeIdentity, "Reuse origin freeze identity"),
    freezeContentHash: sha256(origin.freezeContentHash, "Reuse origin freeze hash"),
    renderIdentity: origin.renderIdentity,
    manifestContentHash: sha256(origin.manifestContentHash, "Reuse origin manifest hash"),
    cacheIdentity: origin.cacheIdentity,
  });
}

export function prepareSegmentManifestV1(request: SegmentRenderRequestV1, execution: SegmentRendererExecutionV1, reusedFrom?: SegmentReuseOriginV1): SegmentManifestV1 {
  if (!(execution.bytes instanceof Uint8Array) || execution.bytes.byteLength < 1 || execution.bytes.byteLength > officialSegmentRenderPolicyV1.bounds.maximumOutputBytes) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Rendered segment bytes are absent or outside bounds.");
  const media = validateMedia(execution.media, request.scene.frameCount);
  const origin = reusedFrom === undefined ? undefined : parseReuseOrigin(reusedFrom);
  if (origin?.renderIdentity === request.renderIdentity || origin?.freezeIdentity === request.freezeIdentity) {
    return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "Reused bytes must originate from a distinct frozen request.");
  }
  const payload = freeze({ schemaVersion: "segment-manifest.v1" as const, renderIdentity: request.renderIdentity, requestContentHash: hash(request as unknown as Canonical), outputSha256: hash(execution.bytes), outputBytes: execution.bytes.byteLength, media, runtimeReportHash: request.runtime.reportHash, ...(origin === undefined ? {} : { reusedFrom: origin }) });
  return freeze({ ...payload, contentHash: hash(payload as unknown as Canonical) });
}

export function rehydrateSegmentManifestV1(value: unknown): SegmentManifestV1 {
  assertSafeJson(value, "SegmentManifestV1");
  const keys = ["schemaVersion", "renderIdentity", "requestContentHash", "outputSha256", "outputBytes", "media", "runtimeReportHash", "contentHash"];
  if (value !== null && typeof value === "object" && Object.hasOwn(value, "reusedFrom")) keys.push("reusedFrom");
  const root = exactKeys(value, keys, "SegmentManifestV1");
  exactKeys(root.media, ["codecName", "profile", "level", "pixelFormat", "width", "height", "frameRate", "timeBase", "frameCount", "durationMs", "audioStreamCount"], "SegmentManifestV1 media");
  const normalized = JSON.parse(canonical(value as Canonical)) as SegmentManifestV1; const { contentHash, ...payload } = normalized;
  if (normalized.schemaVersion !== "segment-manifest.v1" || !/^segment-render\.v1:[0-9a-f]{64}$/u.test(normalized.renderIdentity) || !Number.isSafeInteger(normalized.outputBytes) || normalized.outputBytes < 1 || normalized.outputBytes > officialSegmentRenderPolicyV1.bounds.maximumOutputBytes || sha256(normalized.outputSha256, "Manifest output hash") !== normalized.outputSha256 || sha256(normalized.requestContentHash, "Manifest request hash") !== normalized.requestContentHash || sha256(normalized.runtimeReportHash, "Manifest runtime hash") !== normalized.runtimeReportHash || sha256(contentHash, "Manifest content hash") !== contentHash || contentHash !== hash(payload as unknown as Canonical)) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "SegmentManifestV1 is not canonical.");
  if (normalized.reusedFrom !== undefined && parseReuseOrigin(normalized.reusedFrom).renderIdentity === normalized.renderIdentity) {
    return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "A segment manifest cannot reuse itself.");
  }
  validateMedia(normalized.media, normalized.media.frameCount); return freeze(normalized);
}

export function rehydrateSegmentRenderResultV1(value: unknown): SegmentRenderResultV1 {
  assertSafeJson(value, "SegmentRenderResultV1"); const root = exactKeys(value, ["schemaVersion", "renderIdentity", "manifest"], "SegmentRenderResultV1");
  const manifest = rehydrateSegmentManifestV1(root.manifest);
  if (root.schemaVersion !== "segment-render-result.v1" || root.renderIdentity !== manifest.renderIdentity) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "SegmentRenderResultV1 identity is invalid.");
  return freeze({ schemaVersion: "segment-render-result.v1", renderIdentity: manifest.renderIdentity, manifest });
}
export class RenderSegment {
  public constructor(private readonly renderer: SegmentRenderer) {}
  public async execute(input: RenderSegmentInput): Promise<RenderedSegmentV1> {
    const prepared = createSegmentRenderRequestV1(input);
    if (input.signal?.aborted === true) return failure("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", "Segment rendering was cancelled before execution.");
    const execution = await this.renderer.render({ ...prepared, ...(input.signal === undefined ? {} : { signal: input.signal }) });
    const bytes = Uint8Array.from(execution.bytes); const manifest = prepareSegmentManifestV1(prepared.request, { bytes, media: execution.media });
    return freeze({ bytes, result: freeze({ schemaVersion: "segment-render-result.v1" as const, renderIdentity: prepared.request.renderIdentity, manifest }) });
  }
}
