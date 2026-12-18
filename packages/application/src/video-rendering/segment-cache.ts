import { createHash } from "node:crypto";

import {
  createSegmentCacheIdentityV1,
  officialVideoRenderProfileV1,
  rehydrateRenderPlanFreezeV1,
  type SegmentCacheIdentityV1,
} from "@mediapilot/domain";

import {
  createObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
  type ObjectStorage,
  type ObjectStorageObject,
} from "../object-storage/object-storage.js";
import {
  createSegmentRenderRequestV1,
  prepareSegmentManifestV1,
  RenderSegment,
  SegmentRenderError,
  rehydrateSegmentManifestV1,
  type RenderSegmentInput,
  type RenderedSegmentV1,
  type SegmentRenderer,
} from "./segment-rendering.js";

export const segmentCacheErrorCodes = Object.freeze([
  "SEGMENT_CACHE_INPUT_INVALID",
  "SEGMENT_CACHE_STORAGE_UNKNOWN_RESULT",
  "SEGMENT_CACHE_OBJECT_DIVERGENT",
  "SEGMENT_CACHE_RECONCILIATION_REQUIRED",
] as const);
export type SegmentCacheErrorCode = (typeof segmentCacheErrorCodes)[number];
export type SegmentCacheErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";

export class SegmentCacheError extends Error {
  public constructor(public readonly code: SegmentCacheErrorCode, public readonly classification: SegmentCacheErrorClassification, message: string, public readonly cause?: unknown) { super(message); }
}

export interface SegmentCacheStorage extends ObjectStorage {
  get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>;
}
export interface RenderSegmentWithCacheInput extends RenderSegmentInput {
  /** The direct predecessor from the authenticated correction lineage. */
  readonly predecessor?: Pick<RenderSegmentInput, "freeze" | "validationReport">;
}
export interface CachedRenderedSegmentV1 extends RenderedSegmentV1 {
  readonly cacheIdentity: SegmentCacheIdentityV1;
  readonly cacheOutcome: "REUSED" | "CREATED";
  readonly mediaObjectKey: string;
  readonly manifestObjectKey: string;
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
const mediaMimeType = "video/mp4";
const manifestMimeType = "application/json";
const mediaArtifactId = "segment-cache-media-v1";
const manifestArtifactId = "segment-cache-manifest-v1";
function failure(code: SegmentCacheErrorCode, classification: SegmentCacheErrorClassification, message: string, cause?: unknown): never { throw new SegmentCacheError(code, classification, message, cause); }
function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Canonical): string { if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value); if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : failure("SEGMENT_CACHE_INPUT_INVALID", "PERMANENT", "Manifest contains a non-finite number."); if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`; }
function cachePathSegment(value: string, field: string): string { if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(value)) failure("SEGMENT_CACHE_INPUT_INVALID", "PERMANENT", `${field} cannot be represented in a canonical Object Storage key.`); return value; }
function cacheKeys(identity: SegmentCacheIdentityV1): Readonly<{ readonly media: string; readonly manifest: string }> {
  const prefix = `workspaces/${cachePathSegment(identity.workspaceId, "workspaceId")}/channels/${cachePathSegment(identity.channelProfileId, "channelProfileId")}/segment-cache/v1/${identity.identity.slice("segment-cache.v1:".length)}`;
  return Object.freeze({ media: normalizeObjectStorageKey(`${prefix}/segment.mp4`), manifest: normalizeObjectStorageKey(`${prefix}/segment-manifest.json`) });
}
function identityFor(request: ReturnType<typeof createSegmentRenderRequestV1>["request"], renderPlanVersion: number): SegmentCacheIdentityV1 {
  return createSegmentCacheIdentityV1({
    workspaceId: request.workspaceId, channelProfileId: request.channelProfileId, freezeIdentity: request.freezeIdentity, freezeContentHash: request.freezeContentHash, renderIdentity: request.renderIdentity, validationReportContentHash: request.validationReportContentHash,
    renderPlan: { id: request.renderPlanId, version: renderPlanVersion, sourceContentHash: request.sourceRenderPlanContentHash, frozenContentHash: request.frozenRenderPlanContentHash },
    scene: { id: request.scene.sceneId, position: request.scene.position, startMs: request.scene.startMs, endMs: request.scene.endMs }, source: request.source.kind === "ASSET" ? { kind: "ASSET", assetId: request.source.assetId, assetVersionId: request.source.assetVersionId, assetSha256: request.source.assetSha256, derivativeIdentity: request.source.derivativeIdentity, derivativeContentHash: request.source.derivativeContentHash, parentAssetVersionId: request.source.parentAssetVersionId, parentAssetSha256: request.source.parentAssetSha256 } : { kind: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET" },
    template: { versionId: request.templateVersionId, version: request.templateVersion, contentHash: request.templateContentHash },
    renderProfile: { version: request.renderProfileVersion, contentHash: request.renderProfileContentHash, width: officialVideoRenderProfileV1.width, height: officialVideoRenderProfileV1.height, frameRate: "30/1", codec: officialVideoRenderProfileV1.codec, codecProfile: officialVideoRenderProfileV1.codecProfile, codecLevel: officialVideoRenderProfileV1.codecLevel, pixelFormat: officialVideoRenderProfileV1.pixelFormat },
    renderPolicy: { version: request.segmentPolicyVersion, contentHash: request.segmentPolicyContentHash, varietyVersion: request.varietyPolicyVersion, varietyHash: request.varietyPolicyHash, varietyReportContentHash: request.varietyReportContentHash },
    runtime: { version: request.runtime.runtimeVersion, ffmpegVersion: request.runtime.ffmpegVersion, ffprobeVersion: request.runtime.ffprobeVersion, imageDigest: request.runtime.imageDigest, reportHash: request.runtime.reportHash, capabilitiesHash: request.runtime.capabilitiesHash },
  });
}
function expectedObject(objectKey: string, bytes: Uint8Array, artifactId: string, generationKey: string, mimeType: string): Readonly<{ readonly objectKey: string; readonly sizeBytes: number; readonly sha256: string; readonly artifactId: string; readonly generationKey: string; readonly mimeType: string }> { return Object.freeze({ objectKey, sizeBytes: bytes.byteLength, sha256: sha256(bytes), artifactId, generationKey, mimeType }); }
function assertObject(object: ObjectStorageObject, expected: ReturnType<typeof expectedObject>): void { if (object.mimeType !== expected.mimeType || !objectStorageObjectMatches(object, expected)) failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "A cache object does not match its immutable identity, checksum, size, or content type."); }

type SegmentRequest = ReturnType<typeof createSegmentRenderRequestV1>["request"];

function comparableRenderInputs(request: SegmentRequest): string {
  // Both full requests are validated independently. Only the immutable run and whole-plan evidence may differ.
  const {
    productionRunId: _run, renderPlanId: _plan, freezeIdentity: _freeze, freezeContentHash: _freezeHash,
    sourceRenderPlanContentHash: _source, frozenRenderPlanContentHash: _frozen,
    validationReportContentHash: _validation, varietyReportContentHash: _variety, renderIdentity: _identity,
    ...inputs
  } = request;
  return canonical(inputs as unknown as Canonical);
}

/**
 * Reads an already-rendered cache pair without permitting a renderer fallback.
 * READY-artifact reconciliation uses this to rebind a VideoMaster to the
 * current immutable freeze and exact physical segment evidence.
 */
export async function verifySegmentCacheHitV1(
  storage: SegmentCacheStorage,
  request: ReturnType<typeof createSegmentRenderRequestV1>["request"],
  renderPlanVersion: number,
): Promise<CachedRenderedSegmentV1> {
  const identity = identityFor(request, renderPlanVersion);
  const keys = cacheKeys(identity);
  let mediaHead: Awaited<ReturnType<SegmentCacheStorage["head"]>>;
  let manifestHead: Awaited<ReturnType<SegmentCacheStorage["head"]>>;
  try { [mediaHead, manifestHead] = await Promise.all([storage.head(keys.media), storage.head(keys.manifest)]); }
  catch (error) { return failure("SEGMENT_CACHE_STORAGE_UNKNOWN_RESULT", "RECONCILIATION_REQUIRED", "Object Storage HEAD result is uncertain.", error); }
  if (!mediaHead.exists || !manifestHead.exists) return failure("SEGMENT_CACHE_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Segment cache pair is physically incomplete.");
  let manifestRead: Awaited<ReturnType<SegmentCacheStorage["get"]>>;
  let mediaRead: Awaited<ReturnType<SegmentCacheStorage["get"]>>;
  try { [manifestRead, mediaRead] = await Promise.all([storage.get(keys.manifest), storage.get(keys.media)]); }
  catch (error) { return failure("SEGMENT_CACHE_STORAGE_UNKNOWN_RESULT", "RECONCILIATION_REQUIRED", "Object Storage GET result is uncertain.", error); }
  const manifestBytes = Uint8Array.from(manifestRead.bytes);
  const mediaBytes = Uint8Array.from(mediaRead.bytes);
  const generationKey = identity.identity;
  const manifestExpected = expectedObject(keys.manifest, manifestBytes, manifestArtifactId, generationKey, manifestMimeType);
  assertObject(manifestHead.object, manifestExpected);
  assertObject(manifestRead.object, manifestExpected);
  let manifest;
  try { manifest = rehydrateSegmentManifestV1(JSON.parse(new TextDecoder().decode(manifestBytes))); }
  catch (error) { return failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "Cache manifest is missing, malformed, or non-canonical.", error); }
  let expectedManifest;
  try { expectedManifest = prepareSegmentManifestV1(request, { bytes: mediaBytes, media: manifest.media }, manifest.reusedFrom); }
  catch (error) { return failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "Cache media evidence does not conform to the current request.", error); }
  if (canonical(manifest as unknown as Canonical) !== canonical(expectedManifest as unknown as Canonical)) failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "Cache manifest does not exactly prove the requested render identity and media evidence.");
  const mediaExpected = expectedObject(keys.media, mediaBytes, mediaArtifactId, generationKey, mediaMimeType);
  assertObject(mediaHead.object, mediaExpected);
  assertObject(mediaRead.object, mediaExpected);
  return Object.freeze({ bytes: mediaBytes, result: Object.freeze({ schemaVersion: "segment-render-result.v1" as const, renderIdentity: manifest.renderIdentity, manifest }), cacheIdentity: identity, cacheOutcome: "REUSED" as const, mediaObjectKey: keys.media, manifestObjectKey: keys.manifest });
}

/** Reuses only a fully verified immutable media/manifest pair; Object Storage remains the cache, not business state. */
export class RenderSegmentWithCache {
  private readonly renderer: RenderSegment;
  private readonly inFlight = new Map<string, Promise<CachedRenderedSegmentV1>>();
  public constructor(renderer: SegmentRenderer, private readonly storage: SegmentCacheStorage) { this.renderer = new RenderSegment(renderer); }
  public async execute(input: RenderSegmentWithCacheInput): Promise<CachedRenderedSegmentV1> {
    const prepared = createSegmentRenderRequestV1(input); const identity = identityFor(prepared.request, rehydrateRenderPlanFreezeV1(input.freeze).renderPlanVersionNumber); const existing = this.inFlight.get(identity.identity);
    if (existing !== undefined) return await existing;
    const operation = this.executePrepared(input, prepared.request, identity); this.inFlight.set(identity.identity, operation);
    try { return await operation; } finally { if (this.inFlight.get(identity.identity) === operation) this.inFlight.delete(identity.identity); }
  }
  private async reusePredecessor(input: RenderSegmentWithCacheInput, request: SegmentRequest): Promise<RenderedSegmentV1 | null> {
    const predecessor = input.predecessor;
    if (predecessor === undefined) return null;
    const priorFreeze = rehydrateRenderPlanFreezeV1(predecessor.freeze);
    if (priorFreeze.workspaceId !== request.workspaceId || priorFreeze.channelProfileId !== request.channelProfileId ||
        priorFreeze.storyId !== request.storyId || priorFreeze.productionRunId === request.productionRunId ||
        priorFreeze.frozenAt >= input.freeze.frozenAt || predecessor.validationReport.verdict !== "PASS") return null;

    let priorRequest: SegmentRequest;
    try {
      // Reusing the current physical inputs is safe only when they also pass the exact predecessor freeze.
      priorRequest = createSegmentRenderRequestV1({ ...input, ...predecessor }).request;
    } catch (error) {
      if (error instanceof SegmentRenderError && (error.code === "SEGMENT_RENDER_INPUT_INVALID" || error.code === "SEGMENT_RENDER_EVIDENCE_INVALID")) return null;
      throw error;
    }
    if (comparableRenderInputs(request) !== comparableRenderInputs(priorRequest)) return null;

    const priorIdentity = identityFor(priorRequest, priorFreeze.renderPlanVersionNumber);
    const prior = await this.readHit(priorRequest, priorIdentity, cacheKeys(priorIdentity));
    if (prior === null) return null;

    const manifest = prepareSegmentManifestV1(request, { bytes: prior.bytes, media: prior.result.manifest.media }, {
      schemaVersion: "segment-reuse-origin.v1",
      freezeIdentity: priorRequest.freezeIdentity,
      freezeContentHash: priorRequest.freezeContentHash,
      renderIdentity: priorRequest.renderIdentity,
      manifestContentHash: prior.result.manifest.contentHash,
      cacheIdentity: prior.cacheIdentity.identity,
    });
    return Object.freeze({ bytes: prior.bytes, result: Object.freeze({ schemaVersion: "segment-render-result.v1", renderIdentity: request.renderIdentity, manifest }) });
  }

  private async executePrepared(input: RenderSegmentWithCacheInput, request: SegmentRequest, identity: SegmentCacheIdentityV1): Promise<CachedRenderedSegmentV1> {
    const keys = cacheKeys(identity); const hit = await this.readHit(request, identity, keys);
    if (hit !== null) {
      if (hit.result.manifest.reusedFrom !== undefined) {
        const verified = await this.reusePredecessor(input, request);
        if (verified === null) return failure("SEGMENT_CACHE_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "The prior frozen segment evidence for this cached transfer is unavailable.");
        if (verified.result.manifest.contentHash !== hit.result.manifest.contentHash) return failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "The cached transfer differs from the verified predecessor.");
      }
      return hit;
    }
    const reused = await this.reusePredecessor(input, request);
    const rendered = reused ?? await this.renderer.execute(input); await this.assertPartialManifestMatches(request, identity, keys, rendered); const manifestBytes = new TextEncoder().encode(canonical(rendered.result.manifest as unknown as Canonical)); const generationKey = identity.identity;
    const mediaRequest = createObjectStoragePutIfAbsentRequest({ objectKey: keys.media, bytes: rendered.bytes, mimeType: mediaMimeType, expectedSha256: rendered.result.manifest.outputSha256, metadata: { "artifact-id": mediaArtifactId, "generation-key": generationKey, sha256: rendered.result.manifest.outputSha256 } });
    const mediaOutcome = await this.putAndProve(mediaRequest, expectedObject(keys.media, rendered.bytes, mediaArtifactId, generationKey, mediaMimeType));
    const manifestRequest = createObjectStoragePutIfAbsentRequest({ objectKey: keys.manifest, bytes: manifestBytes, mimeType: manifestMimeType, metadata: { "artifact-id": manifestArtifactId, "generation-key": generationKey, sha256: sha256(manifestBytes) } });
    const manifestOutcome = await this.putAndProve(manifestRequest, expectedObject(keys.manifest, manifestBytes, manifestArtifactId, generationKey, manifestMimeType));
    const verified = await this.readHit(request, identity, keys);
    if (verified === null) failure("SEGMENT_CACHE_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Segment cache promotion cannot be observed as a complete verified pair.");
    return Object.freeze({ ...verified, cacheOutcome: reused === null && mediaOutcome === "CREATED" && manifestOutcome === "CREATED" ? "CREATED" as const : "REUSED" as const });
  }
  private async putAndProve(request: ReturnType<typeof createObjectStoragePutIfAbsentRequest>, expected: ReturnType<typeof expectedObject>): Promise<"CREATED" | "ALREADY_EXISTS"> {
    let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try { outcome = (await this.storage.putIfAbsent(request)).outcome; } catch { /* HEAD reconciliation below is authoritative. */ }
    const head = await this.head(request.objectKey); if (!head.exists) failure("SEGMENT_CACHE_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Cache promotion outcome is uncertain and the object is absent after HEAD reconciliation.");
    assertObject(head.object, expected); return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS";
  }
  private async readHit(request: ReturnType<typeof createSegmentRenderRequestV1>["request"], identity: SegmentCacheIdentityV1, keys: Readonly<{ readonly media: string; readonly manifest: string }>): Promise<CachedRenderedSegmentV1 | null> {
    const [mediaHead, manifestHead] = await Promise.all([this.head(keys.media), this.head(keys.manifest)]);
    if (!mediaHead.exists || !manifestHead.exists) return null;
    return verifySegmentCacheHitV1(this.storage, request, identity.renderPlan.version);
  }
  private async assertPartialManifestMatches(request: ReturnType<typeof createSegmentRenderRequestV1>["request"], identity: SegmentCacheIdentityV1, keys: Readonly<{ readonly media: string; readonly manifest: string }>, rendered: RenderedSegmentV1): Promise<void> {
    const head = await this.head(keys.manifest); if (!head.exists) return;
    const read = await this.get(keys.manifest); const bytes = Uint8Array.from(read.bytes); const expected = expectedObject(keys.manifest, bytes, manifestArtifactId, identity.identity, manifestMimeType); assertObject(head.object, expected); assertObject(read.object, expected);
    let stored;
    try { stored = rehydrateSegmentManifestV1(JSON.parse(new TextDecoder().decode(bytes))); }
    catch (error) { return failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "Partial cache manifest is malformed or non-canonical.", error); }
    const canonicalExpected = prepareSegmentManifestV1(request, { bytes: rendered.bytes, media: rendered.result.manifest.media }, rendered.result.manifest.reusedFrom);
    if (canonical(stored as unknown as Canonical) !== canonical(canonicalExpected as unknown as Canonical)) failure("SEGMENT_CACHE_OBJECT_DIVERGENT", "PERMANENT", "Partial cache manifest diverges from the immutable rendered segment.");
  }
  private async head(key: string) { try { return await this.storage.head(key); } catch (error) { return failure("SEGMENT_CACHE_STORAGE_UNKNOWN_RESULT", "RECONCILIATION_REQUIRED", "Object Storage HEAD result is uncertain.", error); } }
  private async get(key: string) { try { return await this.storage.get(key); } catch (error) { return failure("SEGMENT_CACHE_STORAGE_UNKNOWN_RESULT", "RECONCILIATION_REQUIRED", "Object Storage GET result is uncertain.", error); } }
}
