import { createHash } from "node:crypto";

import {
  createVideoMasterIdentityV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rehydrateVideoMasterIdentityV1,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
  type VideoMasterIdentityV1,
} from "@mediapilot/domain";

import {
  createObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
  type ObjectStorage,
  type ObjectStorageMetadata,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentResult,
} from "../object-storage/object-storage.js";
import {
  prepareSegmentManifestV1,
  rehydrateSegmentRenderRequestV1,
  rehydrateSegmentRenderResultV1,
  renderPlanFreezeMatchesPassReportV1,
  type SegmentMediaProbeV1,
  type SegmentRenderRequestV1,
  type SegmentRenderResultV1,
} from "./segment-rendering.js";

export const videoConcatErrorCodes = Object.freeze([
  "VIDEO_CONCAT_EVIDENCE_INVALID", "VIDEO_CONCAT_SEGMENT_INVALID", "VIDEO_CONCAT_PROCESS_UNAVAILABLE",
  "VIDEO_CONCAT_PROCESS_TIMEOUT", "VIDEO_CONCAT_PROCESS_CANCELLED", "VIDEO_CONCAT_PROCESS_FAILED",
  "VIDEO_CONCAT_OUTPUT_INVALID", "VIDEO_CONCAT_OBJECT_DIVERGENT", "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
] as const);
export type VideoConcatErrorCode = (typeof videoConcatErrorCodes)[number];
export type VideoConcatErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";
export class VideoConcatError extends Error { public constructor(public readonly code: VideoConcatErrorCode, public readonly classification: VideoConcatErrorClassification, message: string, public readonly cause?: unknown) { super(message); this.name = "VideoConcatError"; } }

export interface VideoTimelineFrameV1 { readonly index: number; readonly timestampTicks: number; readonly durationTicks: 3_000 }
export interface VideoTimelineBoundaryV1 {
  readonly afterScenePosition: number;
  readonly expectedCumulativeFrame: number;
  readonly expectedTimestampTicks: number;
  readonly observedFrameBefore: VideoTimelineFrameV1;
  readonly observedFrameAfter: VideoTimelineFrameV1;
  readonly deviationTicks: 0;
  readonly verdict: "PASS";
}
export interface VideoTimelineProofV1 {
  readonly schemaVersion: "video-master-timeline-proof.v1";
  readonly timeBase: "1/90000";
  readonly packetCount: number;
  readonly firstDtsTicks: number;
  readonly lastDtsTicks: number;
  readonly packetDtsMonotonic: true;
  readonly frameDurationTicks: 3_000;
  readonly frameCount: number;
  readonly firstFrame: VideoTimelineFrameV1;
  readonly lastFrame: VideoTimelineFrameV1;
  readonly presentationContinuous: true;
  readonly boundaries: readonly VideoTimelineBoundaryV1[];
}
export interface VideoMasterMediaProbeV1 extends SegmentMediaProbeV1 { readonly startTimeMs: 0; readonly timeline: VideoTimelineProofV1 }
export interface VideoConcatSegmentV1 { readonly request: SegmentRenderRequestV1; readonly result: SegmentRenderResultV1; readonly bytes: Uint8Array }
export interface VideoMasterFileV1 {
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly cleanup: () => Promise<void>;
}
export interface VideoConcatenator {
  concatenate(input: Readonly<{ readonly identity: VideoMasterIdentityV1; readonly segments: readonly VideoConcatSegmentV1[]; readonly signal?: AbortSignal }>): Promise<Readonly<{ readonly file: VideoMasterFileV1; readonly media: VideoMasterMediaProbeV1 }>>;
}
export interface VideoMasterFilePutIfAbsentRequest {
  readonly objectKey: string;
  readonly filePath: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly metadata: ObjectStorageMetadata;
}
export interface VideoMasterStorage extends ObjectStorage {
  get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>;
  putFileIfAbsent(request: VideoMasterFilePutIfAbsentRequest): Promise<ObjectStoragePutIfAbsentResult>;
  materialize(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly file: VideoMasterFileV1 }>>;
  verify(expected: Readonly<{ readonly objectKey: string; readonly mimeType: string; readonly sizeBytes: number; readonly sha256: string; readonly artifactId: string; readonly generationKey: string }>): Promise<ObjectStorageObject>;
}
export interface ConcatenateVideoInput { readonly freeze: RenderPlanFreezeV1; readonly validationReport: RenderPlanValidationReportV1; readonly segments: readonly VideoConcatSegmentV1[]; readonly runtimeReportHash: string; readonly signal?: AbortSignal }
export interface VideoMasterManifestV1 { readonly schemaVersion: "video-master-manifest.v1"; readonly masterIdentity: string; readonly identityContent: VideoMasterIdentityV1; readonly outputSha256: string; readonly outputBytes: number; readonly media: VideoMasterMediaProbeV1; readonly contentHash: string }
export interface ConcatenatedVideoMasterV1 { readonly masterIdentity: VideoMasterIdentityV1; readonly manifest: VideoMasterManifestV1; readonly mediaObjectKey: string; readonly manifestObjectKey: string; readonly outcome: "CREATED" | "REUSED" }

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
type JsonRecord = Record<string, unknown>;
const maximumManifestBytes = 4_194_304;
function fail(code: VideoConcatErrorCode, classification: VideoConcatErrorClassification, message: string, cause?: unknown): never { throw new VideoConcatError(code, classification, message, cause); }
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Canonical): string { if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value); if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Canonical values must be finite."); if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`; }
function sha(value: Canonical | Uint8Array): string { const digest = createHash("sha256"); return value instanceof Uint8Array ? digest.update(value).digest("hex") : digest.update(canonical(value), "utf8").digest("hex"); }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function isSha(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value); }
function safeJson(value: unknown, field: string): void { if (value === null || typeof value === "string" || typeof value === "boolean") return; if (typeof value === "number") { if (!Number.isFinite(value)) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} contains a non-finite number.`); return; } if (typeof value !== "object") fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} is not JSON data.`); const prototype = Object.getPrototypeOf(value); if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} has a foreign prototype.`); const keys = Reflect.ownKeys(value); const descriptors = Object.getOwnPropertyDescriptors(value); if (keys.some((key) => typeof key !== "string")) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} has symbol properties.`); const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[]; for (const key of dataKeys) { const descriptor = descriptors[key]; if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} has accessors or hidden properties.`); safeJson(descriptor.value, `${field}.${key}`); } if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} arrays must be dense.`); }
function exact(value: unknown, keys: readonly string[], field: string): JsonRecord { if (value === null || typeof value !== "object" || Array.isArray(value)) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} must be an object.`); const actual = Object.keys(value).sort(compare); const expected = [...keys].sort(compare); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} properties are invalid.`); return value as JsonRecord; }
function integer(value: unknown, minimum: number, field: string): number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum ? value : fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} must be a bounded safe integer.`); }

function expectedFrames(identity: VideoMasterIdentityV1): number { return identity.segments.reduce((total, segment) => total + segment.frameCount, 0); }
function expectedDuration(identity: VideoMasterIdentityV1): number { return identity.segments.reduce((total, segment) => total + segment.durationMs, 0); }
function frame(value: unknown, expectedIndex: number, field: string): VideoTimelineFrameV1 { const root = exact(value, ["index", "timestampTicks", "durationTicks"], field); if (integer(root.index, 0, `${field}.index`) !== expectedIndex || integer(root.timestampTicks, 0, `${field}.timestampTicks`) !== expectedIndex * 3_000 || root.durationTicks !== 3_000) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", `${field} is not the observed canonical 30 fps frame.`); return freeze({ index: expectedIndex, timestampTicks: expectedIndex * 3_000, durationTicks: 3_000 as const }); }

function validateMasterMedia(value: unknown, identity: VideoMasterIdentityV1, code: "VIDEO_CONCAT_OUTPUT_INVALID" | "VIDEO_CONCAT_OBJECT_DIVERGENT"): VideoMasterMediaProbeV1 {
  const reject = (message: string): never => fail(code, "PERMANENT", message);
  safeJson(value, "VideoMasterMediaProbeV1");
  const root = exact(value, ["codecName", "profile", "level", "pixelFormat", "width", "height", "frameRate", "timeBase", "frameCount", "durationMs", "audioStreamCount", "startTimeMs", "timeline"], "VideoMasterMediaProbeV1");
  const totalFrames = expectedFrames(identity); const duration = expectedDuration(identity); const toleranceMs = officialVideoConcatPolicyV1.bounds.durationToleranceFrames * 1_000 / 30;
  if (root.codecName !== "h264" || root.profile !== "High" || root.level !== 40 || root.pixelFormat !== "yuv420p" || root.width !== 1920 || root.height !== 1080 || root.frameRate !== "30/1" || root.timeBase !== "1/90000" || root.audioStreamCount !== 0 || root.startTimeMs !== 0 || root.frameCount !== totalFrames || typeof root.durationMs !== "number" || !Number.isSafeInteger(root.durationMs) || Math.abs(root.durationMs - duration) > toleranceMs) reject("Master media does not conform to the exact profile, frame count, duration, silence, or zero start contract.");
  const timeline = exact(root.timeline, ["schemaVersion", "timeBase", "packetCount", "firstDtsTicks", "lastDtsTicks", "packetDtsMonotonic", "frameDurationTicks", "frameCount", "firstFrame", "lastFrame", "presentationContinuous", "boundaries"], "VideoTimelineProofV1");
  if (timeline.schemaVersion !== "video-master-timeline-proof.v1" || timeline.timeBase !== "1/90000" || integer(timeline.packetCount, 1, "timeline.packetCount") < totalFrames || typeof timeline.firstDtsTicks !== "number" || !Number.isSafeInteger(timeline.firstDtsTicks) || typeof timeline.lastDtsTicks !== "number" || !Number.isSafeInteger(timeline.lastDtsTicks) || (timeline.lastDtsTicks as number) <= (timeline.firstDtsTicks as number) || timeline.packetDtsMonotonic !== true || timeline.frameDurationTicks !== 3_000 || timeline.frameCount !== totalFrames || timeline.presentationContinuous !== true || !Array.isArray(timeline.boundaries) || timeline.boundaries.length !== identity.segments.length - 1) reject("Master timeline proof is incomplete or divergent.");
  const firstFrame = frame(timeline.firstFrame, 0, "timeline.firstFrame"); const lastFrame = frame(timeline.lastFrame, totalFrames - 1, "timeline.lastFrame");
  const timelineBoundaries = timeline.boundaries as unknown[]; let cumulative = 0; const boundaries = identity.segments.slice(0, -1).map((segment, index) => { cumulative += segment.frameCount; const candidate = exact(timelineBoundaries[index], ["afterScenePosition", "expectedCumulativeFrame", "expectedTimestampTicks", "observedFrameBefore", "observedFrameAfter", "deviationTicks", "verdict"], `timeline.boundaries[${index}]`); if (candidate.afterScenePosition !== segment.position || candidate.expectedCumulativeFrame !== cumulative || candidate.expectedTimestampTicks !== cumulative * 3_000 || candidate.deviationTicks !== 0 || candidate.verdict !== "PASS") reject("Master boundary proof does not match cumulative segment frames."); return freeze({ afterScenePosition: segment.position, expectedCumulativeFrame: cumulative, expectedTimestampTicks: cumulative * 3_000, observedFrameBefore: frame(candidate.observedFrameBefore, cumulative - 1, `timeline.boundaries[${index}].observedFrameBefore`), observedFrameAfter: frame(candidate.observedFrameAfter, cumulative, `timeline.boundaries[${index}].observedFrameAfter`), deviationTicks: 0 as const, verdict: "PASS" as const }); });
  return freeze({ codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount: totalFrames, durationMs: root.durationMs as number, audioStreamCount: 0, startTimeMs: 0, timeline: freeze({ schemaVersion: "video-master-timeline-proof.v1", timeBase: "1/90000", packetCount: timeline.packetCount as number, firstDtsTicks: timeline.firstDtsTicks as number, lastDtsTicks: timeline.lastDtsTicks as number, packetDtsMonotonic: true, frameDurationTicks: 3_000, frameCount: totalFrames, firstFrame, lastFrame, presentationContinuous: true, boundaries: freeze(boundaries) }) });
}

export function prepareVideoMasterManifestV1(identityValue: VideoMasterIdentityV1, execution: Readonly<{ readonly file: Pick<VideoMasterFileV1, "sizeBytes" | "sha256">; readonly media: VideoMasterMediaProbeV1 }>): VideoMasterManifestV1 {
  let identity: VideoMasterIdentityV1; try { identity = rehydrateVideoMasterIdentityV1(identityValue); } catch (error) { return fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Master identity is invalid.", error); }
  if (!Number.isSafeInteger(execution.file.sizeBytes) || execution.file.sizeBytes < 1 || execution.file.sizeBytes > officialVideoConcatPolicyV1.bounds.maximumMasterBytes || !isSha(execution.file.sha256)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Master file evidence is absent or outside the published bound.");
  const media = validateMasterMedia(execution.media, identity, "VIDEO_CONCAT_OUTPUT_INVALID"); const payload = freeze({ schemaVersion: "video-master-manifest.v1" as const, masterIdentity: identity.identity, identityContent: identity, outputSha256: execution.file.sha256, outputBytes: execution.file.sizeBytes, media }); return freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) });
}

export function rehydrateVideoMasterManifestV1(value: unknown, expected: Readonly<{ readonly identity: VideoMasterIdentityV1; readonly sha256: string; readonly sizeBytes: number }>): VideoMasterManifestV1 {
  safeJson(value, "VideoMasterManifestV1"); const root = exact(value, ["schemaVersion", "masterIdentity", "identityContent", "outputSha256", "outputBytes", "media", "contentHash"], "VideoMasterManifestV1");
  if (root.schemaVersion !== "video-master-manifest.v1" || !isSha(root.outputSha256) || !isSha(root.contentHash) || !Number.isSafeInteger(root.outputBytes) || (root.outputBytes as number) < 1 || (root.outputBytes as number) > officialVideoConcatPolicyV1.bounds.maximumMasterBytes) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", "Master manifest header, hash, or size is invalid.");
  let identityContent: VideoMasterIdentityV1; let expectedIdentity: VideoMasterIdentityV1; try { identityContent = rehydrateVideoMasterIdentityV1(root.identityContent); expectedIdentity = rehydrateVideoMasterIdentityV1(expected.identity); } catch (error) { return fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", "Master manifest identityContent is invalid.", error); }
  if (!Number.isSafeInteger(expected.sizeBytes) || expected.sizeBytes < 1 || expected.sizeBytes > officialVideoConcatPolicyV1.bounds.maximumMasterBytes || !isSha(expected.sha256) || root.masterIdentity !== expectedIdentity.identity || identityContent.identity !== expectedIdentity.identity || canonical(identityContent as unknown as Canonical) !== canonical(expectedIdentity as unknown as Canonical) || root.outputBytes !== expected.sizeBytes || root.outputSha256 !== expected.sha256) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", "Master manifest does not bind the current identity and exact media file evidence.");
  const media = validateMasterMedia(root.media, expectedIdentity, "VIDEO_CONCAT_OBJECT_DIVERGENT"); const payload = freeze({ schemaVersion: "video-master-manifest.v1" as const, masterIdentity: expectedIdentity.identity, identityContent: expectedIdentity, outputSha256: root.outputSha256, outputBytes: root.outputBytes, media }); const normalized = freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) }); if (root.contentHash !== normalized.contentHash || canonical(value as Canonical) !== canonical(normalized as unknown as Canonical)) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", "Master manifest contentHash or canonical content is invalid."); return normalized;
}

function matchingEvidence(freezeEvidence: RenderPlanFreezeV1, report: RenderPlanValidationReportV1): void { if (!renderPlanFreezeMatchesPassReportV1(freezeEvidence, report)) fail("VIDEO_CONCAT_EVIDENCE_INVALID", "PERMANENT", "Concatenation requires the exact PASS report for the immutable RenderPlan freeze."); }
function validateSegments(input: ConcatenateVideoInput): Readonly<{ readonly segments: readonly VideoConcatSegmentV1[]; readonly identity: VideoMasterIdentityV1 }> {
  let freezeEvidence: RenderPlanFreezeV1; let report: RenderPlanValidationReportV1; try { freezeEvidence = rehydrateRenderPlanFreezeV1(input.freeze); report = rehydrateRenderPlanValidationReportV1(input.validationReport); } catch (error) { return fail("VIDEO_CONCAT_EVIDENCE_INVALID", "PERMANENT", "RenderPlan freeze or validation report is not canonical.", error); } matchingEvidence(freezeEvidence, report);
  if (!Array.isArray(input.segments) || input.segments.length !== freezeEvidence.frozenRenderPlan.scenes.length || !isSha(input.runtimeReportHash)) fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "Concat requires exactly one segment per frozen scene and a runtime report hash.");
  const byScene = new Map<string, VideoConcatSegmentV1>(); for (const candidate of input.segments) { let request: SegmentRenderRequestV1; let result: SegmentRenderResultV1; try { request = rehydrateSegmentRenderRequestV1(candidate.request); result = rehydrateSegmentRenderResultV1(candidate.result); } catch (error) { return fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A segment request or manifest is not canonical.", error); } if (!(candidate.bytes instanceof Uint8Array) || candidate.bytes.byteLength < 1 || candidate.bytes.byteLength > officialVideoConcatPolicyV1.bounds.maximumSegmentBytes || result.renderIdentity !== request.renderIdentity || result.manifest.outputSha256 !== sha(candidate.bytes) || result.manifest.outputBytes !== candidate.bytes.byteLength || result.manifest.runtimeReportHash !== input.runtimeReportHash) fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A segment checksum, size, identity, or runtime proof diverges."); try { const expectedManifest = prepareSegmentManifestV1(request, { bytes: candidate.bytes, media: result.manifest.media }, result.manifest.reusedFrom); if (canonical(expectedManifest as unknown as Canonical) !== canonical(result.manifest as unknown as Canonical)) fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A segment manifest does not exactly prove its bytes and request."); } catch (error) { if (error instanceof VideoConcatError) throw error; return fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A segment media probe does not satisfy the published profile.", error); } if (byScene.has(request.scene.sceneId)) fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "Duplicate segment scene identifiers are not allowed."); byScene.set(request.scene.sceneId, freeze({ request, result, bytes: Uint8Array.from(candidate.bytes) })); }
  const ordered = freezeEvidence.frozenRenderPlan.scenes.map((scene) => { const segment = byScene.get(scene.sceneId); if (segment === undefined) return fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A frozen RenderPlan scene has no segment."); const request = segment.request; if (request.workspaceId !== freezeEvidence.workspaceId || request.channelProfileId !== freezeEvidence.channelProfileId || request.renderPlanId !== freezeEvidence.renderPlanId || request.freezeIdentity !== freezeEvidence.freezeIdentity || request.freezeContentHash !== freezeEvidence.freezeContentHash || request.validationReportContentHash !== report.contentHash || request.scene.position !== scene.position || request.scene.startMs !== scene.startMs || request.scene.endMs !== scene.endMs || request.scene.durationMs !== scene.durationMs || request.renderProfileContentHash !== officialVideoRenderProfileV1.contentHash) return fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A segment is not bound to the exact frozen RenderPlan scene."); return segment; });
  const identity = createVideoMasterIdentityV1({ workspaceId: freezeEvidence.workspaceId, channelProfileId: freezeEvidence.channelProfileId, renderPlanId: freezeEvidence.renderPlanId, freezeIdentity: freezeEvidence.freezeIdentity, freezeContentHash: freezeEvidence.freezeContentHash, validationReportContentHash: report.contentHash, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, concatPolicyContentHash: officialVideoConcatPolicyV1.contentHash, runtimeReportHash: input.runtimeReportHash, segments: ordered.map((segment) => ({ sceneId: segment.request.scene.sceneId, position: segment.request.scene.position, frameCount: segment.result.manifest.media.frameCount, durationMs: segment.request.scene.durationMs, renderIdentity: segment.request.renderIdentity, manifestContentHash: segment.result.manifest.contentHash, outputSha256: segment.result.manifest.outputSha256, outputBytes: segment.result.manifest.outputBytes })) }); return freeze({ segments: freeze(ordered), identity });
}

export function videoMasterObjectKeysV1(identityValue: VideoMasterIdentityV1): Readonly<{ readonly media: string; readonly manifest: string }> { try { const identity = rehydrateVideoMasterIdentityV1(identityValue); const namespace = sha({ workspaceId: identity.workspaceId, channelProfileId: identity.channelProfileId }); const generation = identity.identity.slice("video-master.v1:".length); const prefix = `workspaces/v1/${namespace}/video-masters/v1/${generation}`; return freeze({ media: normalizeObjectStorageKey(`${prefix}/master.mp4`), manifest: normalizeObjectStorageKey(`${prefix}/master-manifest.json`) }); } catch (error) { if (error instanceof VideoConcatError) throw error; return fail("VIDEO_CONCAT_EVIDENCE_INVALID", "PERMANENT", "Master Object Storage namespace cannot be derived safely.", error); } }
function expectedObject(objectKey: string, evidence: Readonly<{ readonly sizeBytes: number; readonly sha256: string }>, artifactId: string, generationKey: string, mimeType: string) { return freeze({ objectKey, sizeBytes: evidence.sizeBytes, sha256: evidence.sha256, artifactId, generationKey, mimeType }); }
function assertObject(object: ObjectStorageObject, expected: ReturnType<typeof expectedObject>): void { if (object.mimeType !== expected.mimeType || !objectStorageObjectMatches(object, expected)) fail("VIDEO_CONCAT_OBJECT_DIVERGENT", "PERMANENT", "A master object diverges from its immutable identity, checksum, size, or content type."); }

export class ConcatenateVideoMaster {
  private readonly inFlight = new Map<string, Promise<ConcatenatedVideoMasterV1>>();

  public constructor(
    private readonly concatenator: VideoConcatenator,
    private readonly storage: VideoMasterStorage,
  ) {}

  public async execute(input: ConcatenateVideoInput): Promise<ConcatenatedVideoMasterV1> {
    const prepared = validateSegments(input);
    const current = this.inFlight.get(prepared.identity.identity);
    if (current !== undefined) return await current;
    const operation = this.executePrepared(input, prepared);
    this.inFlight.set(prepared.identity.identity, operation);
    try {
      return await operation;
    } finally {
      if (this.inFlight.get(prepared.identity.identity) === operation) {
        this.inFlight.delete(prepared.identity.identity);
      }
    }
  }

  private async executePrepared(
    input: ConcatenateVideoInput,
    prepared: ReturnType<typeof validateSegments>,
  ): Promise<ConcatenatedVideoMasterV1> {
    const objectKeys = videoMasterObjectKeysV1(prepared.identity);
    const existing = await this.readHit(prepared.identity, objectKeys);
    if (existing !== null) return existing;

    let produced: Awaited<ReturnType<VideoConcatenator["concatenate"]>> | null = null;
    try {
      try {
        produced = await this.concatenator.concatenate({
          identity: prepared.identity,
          segments: prepared.segments,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
      } catch (error) {
        if (error instanceof VideoConcatError) throw error;
        return fail(
          "VIDEO_CONCAT_PROCESS_FAILED",
          "TRANSIENT",
          "The video concatenator failed before a master was promoted.",
          error,
        );
      }

      const masterManifest = prepareVideoMasterManifestV1(prepared.identity, produced);
      const mediaExpected = expectedObject(
        objectKeys.media,
        produced.file,
        "video-master-media-v1",
        prepared.identity.identity,
        "video/mp4",
      );
      const manifestBytes = new TextEncoder().encode(
        canonical(masterManifest as unknown as Canonical),
      );
      const manifestEvidence = { sizeBytes: manifestBytes.byteLength, sha256: sha(manifestBytes) };
      const manifestExpected = expectedObject(
        objectKeys.manifest,
        manifestEvidence,
        "video-master-manifest-v1",
        prepared.identity.identity,
        "application/json",
      );

      const mediaOutcome = await this.putFileAndProve({
        objectKey: objectKeys.media,
        filePath: produced.file.filePath,
        mimeType: "video/mp4",
        sizeBytes: produced.file.sizeBytes,
        sha256: produced.file.sha256,
        metadata: {
          "artifact-id": "video-master-media-v1",
          "generation-key": prepared.identity.identity,
          sha256: produced.file.sha256,
        },
      }, mediaExpected);

      const manifestOutcome = await this.putAndProve(
        createObjectStoragePutIfAbsentRequest({
          objectKey: objectKeys.manifest,
          bytes: manifestBytes,
          mimeType: "application/json",
          expectedSha256: manifestExpected.sha256,
          metadata: {
            "artifact-id": "video-master-manifest-v1",
            "generation-key": prepared.identity.identity,
            sha256: manifestExpected.sha256,
          },
        }),
        manifestExpected,
      );

      const verified = await this.readHit(prepared.identity, objectKeys);
      if (verified === null) {
        fail(
          "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
          "RECONCILIATION_REQUIRED",
          "Master promotion cannot be observed as a coherent verified pair.",
        );
      }
      return freeze({
        ...verified,
        outcome: mediaOutcome === "CREATED" && manifestOutcome === "CREATED"
          ? "CREATED" as const
          : "REUSED" as const,
      });
    } finally {
      if (produced !== null) await produced.file.cleanup();
    }
  }

  private async putAndProve(
    request: ReturnType<typeof createObjectStoragePutIfAbsentRequest>,
    expected: ReturnType<typeof expectedObject>,
  ): Promise<"CREATED" | "ALREADY_EXISTS"> {
    let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try {
      outcome = (await this.storage.putIfAbsent(request)).outcome;
    } catch {
      // HEAD reconciliation is authoritative.
    }
    const head = await this.head(request.objectKey);
    if (!head.exists) {
      fail(
        "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
        "RECONCILIATION_REQUIRED",
        "Master promotion is uncertain and absent after HEAD reconciliation.",
      );
    }
    assertObject(head.object, expected);
    return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS";
  }

  private async putFileAndProve(
    request: VideoMasterFilePutIfAbsentRequest,
    expected: ReturnType<typeof expectedObject>,
  ): Promise<"CREATED" | "ALREADY_EXISTS"> {
    let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try {
      outcome = (await this.storage.putFileIfAbsent(request)).outcome;
    } catch {
      // HEAD reconciliation is authoritative.
    }
    const head = await this.head(request.objectKey);
    if (!head.exists) {
      fail(
        "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
        "RECONCILIATION_REQUIRED",
        "Master file promotion is uncertain and absent after HEAD reconciliation.",
      );
    }
    assertObject(head.object, expected);
    return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS";
  }

  private async readHit(
    identity: VideoMasterIdentityV1,
    objectKeys: Readonly<{ readonly media: string; readonly manifest: string }>,
  ): Promise<ConcatenatedVideoMasterV1 | null> {
    const [mediaHead, manifestHead] = await Promise.all([
      this.head(objectKeys.media),
      this.head(objectKeys.manifest),
    ]);
    if (!mediaHead.exists || !manifestHead.exists) return null;

    const storedManifest = await this.get(objectKeys.manifest);
    if (storedManifest.bytes.byteLength < 1 || storedManifest.bytes.byteLength > maximumManifestBytes) {
      fail(
        "VIDEO_CONCAT_OBJECT_DIVERGENT",
        "PERMANENT",
        "Stored master manifest is outside the bounded size.",
      );
    }
    const manifestBytes = Uint8Array.from(storedManifest.bytes);
    const manifestEvidence = { sizeBytes: manifestBytes.byteLength, sha256: sha(manifestBytes) };
    const manifestExpected = expectedObject(
      objectKeys.manifest,
      manifestEvidence,
      "video-master-manifest-v1",
      identity.identity,
      "application/json",
    );
    assertObject(manifestHead.object, manifestExpected);
    assertObject(storedManifest.object, manifestExpected);

    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
    } catch (error) {
      return fail(
        "VIDEO_CONCAT_OBJECT_DIVERGENT",
        "PERMANENT",
        "Master manifest is malformed UTF-8 JSON.",
        error,
      );
    }

    const restored = rehydrateVideoMasterManifestV1(parsed, {
      identity,
      sha256: mediaHead.object.sha256,
      sizeBytes: mediaHead.object.sizeBytes,
    });
    const mediaExpected = expectedObject(
      objectKeys.media,
      { sizeBytes: restored.outputBytes, sha256: restored.outputSha256 },
      "video-master-media-v1",
      identity.identity,
      "video/mp4",
    );
    assertObject(mediaHead.object, mediaExpected);
    const verified = await this.verify(mediaExpected);
    assertObject(verified, mediaExpected);

    return freeze({
      masterIdentity: identity,
      manifest: restored,
      mediaObjectKey: objectKeys.media,
      manifestObjectKey: objectKeys.manifest,
      outcome: "REUSED" as const,
    });
  }

  private async head(key: string) {
    try {
      return await this.storage.head(key);
    } catch (error) {
      return fail(
        "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
        "RECONCILIATION_REQUIRED",
        "Object Storage HEAD result is uncertain.",
        error,
      );
    }
  }

  private async get(key: string) {
    try {
      return await this.storage.get(key);
    } catch (error) {
      return fail(
        "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
        "RECONCILIATION_REQUIRED",
        "Object Storage GET result is uncertain.",
        error,
      );
    }
  }

  private async verify(expected: Parameters<VideoMasterStorage["verify"]>[0]) {
    try {
      return await this.storage.verify(expected);
    } catch (error) {
      return fail(
        "VIDEO_CONCAT_RECONCILIATION_REQUIRED",
        "RECONCILIATION_REQUIRED",
        "Object Storage streaming verification is uncertain.",
        error,
      );
    }
  }
}

