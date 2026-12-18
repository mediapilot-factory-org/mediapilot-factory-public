import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { createVideoMasterIdentityV1, type RenderPlanFreezeV1, type RenderPlanValidationReportV1, type VideoMasterIdentityV1 } from "@mediapilot/domain";
import { ConcatenateVideoMaster, VideoConcatError, createSegmentRenderRequestV1, prepareSegmentManifestV1, rehydrateVideoMasterManifestV1, videoMasterObjectKeysV1, type ObjectStorageObject, type ObjectStoragePutIfAbsentRequest, type VideoConcatSegmentV1, type VideoConcatenator, type VideoFfmpegRuntimeProofV1, type VideoMasterManifestV1, type VideoMasterFilePutIfAbsentRequest, type VideoMasterMediaProbeV1, type VideoMasterStorage } from "../src/index.js";

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s9-001");
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const canonical = (value: Canonical): string => value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const capabilities = ["encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file"];
const runtime: VideoFfmpegRuntimeProofV1 = Object.freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageReference: `registry.invalid/ffmpeg:8.1.2@sha256:${"1".repeat(64)}`, imageDigest: "1".repeat(64), platform: "linux", architecture: "amd64", capabilities: Object.freeze(capabilities), capabilitiesHash: hash(JSON.stringify(capabilities)), reportHash: "2".repeat(64) });
const freeze = JSON.parse(await readFile(resolve(evidence, "asset-static.freeze.json"), "utf8")) as RenderPlanFreezeV1;
const report = JSON.parse(await readFile(resolve(evidence, "asset-static.validation-report.json"), "utf8")) as RenderPlanValidationReportV1;
const reference = new Uint8Array(await readFile(resolve(evidence, "reference.png")));

class Store implements VideoMasterStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public throwAfterPut = false;

  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    return this.putBytes(request.objectKey, request.bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async putFileIfAbsent(request: VideoMasterFilePutIfAbsentRequest) {
    const bytes = new Uint8Array(await readFile(request.filePath));
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(hash(bytes), request.sha256);
    return this.putBytes(request.objectKey, bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async head(key: string) {
    const value = this.objects.get(key);
    return value === undefined
      ? { exists: false as const }
      : { exists: true as const, object: value.object };
  }

  public async get(key: string) {
    const value = this.objects.get(key);
    if (value === undefined) throw new Error("missing");
    return { object: value.object, bytes: Uint8Array.from(value.bytes) };
  }

  public async verify(expected: Parameters<VideoMasterStorage["verify"]>[0]) {
    const value = this.objects.get(expected.objectKey);
    if (
      value === undefined ||
      value.object.mimeType !== expected.mimeType ||
      value.object.sizeBytes !== expected.sizeBytes ||
      value.object.sha256 !== expected.sha256 ||
      value.object.metadata["artifact-id"] !== expected.artifactId ||
      value.object.metadata["generation-key"] !== expected.generationKey ||
      value.bytes.byteLength !== expected.sizeBytes ||
      hash(value.bytes) !== expected.sha256
    ) throw new Error("verification mismatch");
    return value.object;
  }

  public async materialize(): ReturnType<VideoMasterStorage["materialize"]> {
    throw new Error("not used");
  }

  private async putBytes(
    objectKey: string,
    bytes: Uint8Array,
    mimeType: string,
    sha256: string,
    metadata: ObjectStoragePutIfAbsentRequest["metadata"],
  ) {
    const existing = this.objects.get(objectKey);
    if (existing !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: existing.object };
    const object = Object.freeze({ objectKey, mimeType, sizeBytes: bytes.byteLength, sha256, metadata });
    this.objects.set(objectKey, Object.freeze({ object, bytes: Uint8Array.from(bytes) }));
    if (this.throwAfterPut) throw new Error("uncertain acknowledgement");
    return { outcome: "CREATED" as const, object };
  }
}

async function fileBackedMaster(bytes = new Uint8Array([9, 8, 7])) {
  const directory = await mkdtemp(join(tmpdir(), "mpf-concat-review-"));
  const filePath = join(directory, "master.mp4");
  await writeFile(filePath, bytes);
  return Object.freeze({
    filePath,
    sizeBytes: bytes.byteLength,
    sha256: hash(bytes),
    cleanup: async () => await rm(directory, { recursive: true, force: true }),
  });
}

async function segments(): Promise<readonly VideoConcatSegmentV1[]> {
  const output: VideoConcatSegmentV1[] = [];
  for (const scene of freeze.frozenRenderPlan.scenes) { const selection = freeze.sceneSelections.find((candidate) => candidate.sceneId === scene.sceneId)!; const prepared = createSegmentRenderRequestV1({ freeze, validationReport: report, sceneId: scene.sceneId, runtime, ...(selection.outcome === "ASSET" ? { asset: { fileName: "reference.png", mediaType: "image/png" as const, bytes: reference } } : {}) }); const bytes = new Uint8Array([scene.position, 2, 3, 4]); const media = { codecName: "h264" as const, profile: "High" as const, level: 40 as const, pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, timeBase: "1/90000" as const, frameCount: prepared.request.scene.frameCount, durationMs: prepared.request.scene.durationMs, audioStreamCount: 0 as const }; const manifest = prepareSegmentManifestV1(prepared.request, { bytes, media }); output.push({ request: prepared.request, result: { schemaVersion: "segment-render-result.v1", renderIdentity: prepared.request.renderIdentity, manifest }, bytes }); }
  return output;
}
function mediaFor(values: readonly VideoConcatSegmentV1[]): VideoMasterMediaProbeV1 { const frameCount = values.reduce((total, value) => total + value.result.manifest.media.frameCount, 0); const durationMs = values.reduce((total, value) => total + value.request.scene.durationMs, 0); let cumulative = 0; const boundaries = values.slice(0, -1).map((value) => { cumulative += value.result.manifest.media.frameCount; return { afterScenePosition: value.request.scene.position, expectedCumulativeFrame: cumulative, expectedTimestampTicks: cumulative * 3_000, observedFrameBefore: { index: cumulative - 1, timestampTicks: (cumulative - 1) * 3_000, durationTicks: 3_000 as const }, observedFrameAfter: { index: cumulative, timestampTicks: cumulative * 3_000, durationTicks: 3_000 as const }, deviationTicks: 0 as const, verdict: "PASS" as const }; }); return { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount, durationMs, audioStreamCount: 0, startTimeMs: 0, timeline: { schemaVersion: "video-master-timeline-proof.v1", timeBase: "1/90000", packetCount: frameCount, firstDtsTicks: -6_000, lastDtsTicks: (frameCount - 3) * 3_000, packetDtsMonotonic: true, frameDurationTicks: 3_000, frameCount, firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 }, lastFrame: { index: frameCount - 1, timestampTicks: (frameCount - 1) * 3_000, durationTicks: 3_000 }, presentationContinuous: true, boundaries } }; }
function good(counter: { calls: number }, order?: number[]): VideoConcatenator { return { async concatenate(input) { counter.calls += 1; order?.push(...input.segments.map((value) => value.request.scene.position)); return { file: await fileBackedMaster(), media: mediaFor(input.segments) }; } }; }
const concatInput = (values: readonly VideoConcatSegmentV1[]) => ({ freeze, validationReport: report, segments: values, runtimeReportHash: runtime.reportHash });
const permanent = (code: string) => (error: unknown) => error instanceof VideoConcatError && error.code === code && error.classification === "PERMANENT";
function rehashReport(field: keyof RenderPlanValidationReportV1, replacement: unknown): RenderPlanValidationReportV1 { const changed = { ...structuredClone(report), [field]: replacement } as unknown as Record<string, unknown>; delete changed.contentHash; return { ...changed, contentHash: hash(canonical(changed as Canonical)) } as unknown as RenderPlanValidationReportV1; }

test("multi-segment delivery order is normalized from RenderPlan and retry is a verified hit", async () => { const values = await segments(); const store = new Store(); const counter = { calls: 0 }; const order: number[] = []; const useCase = new ConcatenateVideoMaster(good(counter, order), store); const first = await useCase.execute(concatInput([...values].reverse())); const second = await useCase.execute(concatInput(values)); assert.deepEqual(order, [1, 2]); assert.equal(counter.calls, 1); assert.equal(first.outcome, "CREATED"); assert.equal(second.outcome, "REUSED"); assert.equal(first.masterIdentity.identity, second.masterIdentity.identity); assert.equal(first.manifest.media.timeline.boundaries[0]!.expectedCumulativeFrame, 30); });

test("direct, reversed and randomized delivery produce the same identity and contract", async () => { const values = await segments(); const identities: string[] = []; const hashes: string[] = []; for (const ordered of [values, [...values].reverse(), [values[1]!, values[0]!]]) { const result = await new ConcatenateVideoMaster({ async concatenate(input) { identities.push(input.identity.identity); return { file: await fileBackedMaster(), media: mediaFor(input.segments) }; } }, new Store()).execute(concatInput(ordered)); hashes.push(result.manifest.contentHash); } assert.equal(new Set(identities).size, 1); assert.equal(new Set(hashes).size, 1); });

test("PASS, zero errors and all eleven exact freeze/report dimensions are required before FFmpeg", async () => { const values = await segments(); const dimensions: Array<keyof RenderPlanValidationReportV1> = ["workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId", "renderPlanVersionNumber", "freezeIdentity", "freezeContentHash", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash", "varietyReportContentHash"]; let calls = 0; const useCase = new ConcatenateVideoMaster({ async concatenate() { calls += 1; throw new Error("must not run"); } }, new Store()); for (const field of dimensions) { const original = report[field]; const replacement = typeof original === "number" ? original + 1 : field.toLowerCase().includes("hash") ? "f".repeat(64) : `${String(original)}-other`; await assert.rejects(() => useCase.execute({ ...concatInput(values), validationReport: rehashReport(field, replacement) }), permanent("VIDEO_CONCAT_EVIDENCE_INVALID"), field); } await assert.rejects(() => useCase.execute({ ...concatInput(values), validationReport: rehashReport("verdict", "FAIL") }), permanent("VIDEO_CONCAT_EVIDENCE_INVALID")); const nonzero = structuredClone(report) as unknown as Record<string, unknown>; nonzero.summary = { warnings: 0, errors: 1 }; delete nonzero.contentHash; await assert.rejects(() => useCase.execute({ ...concatInput(values), validationReport: { ...nonzero, contentHash: hash(canonical(nonzero as Canonical)) } as unknown as RenderPlanValidationReportV1 }), permanent("VIDEO_CONCAT_EVIDENCE_INVALID")); assert.equal(calls, 0); });

test("missing, duplicate, extra, corrupt and foreign segment tuples never call FFmpeg", async () => { const values = await segments(); let calls = 0; const useCase = new ConcatenateVideoMaster({ async concatenate() { calls += 1; throw new Error("must not run"); } }, new Store()); const corrupt = { ...values[0]!, bytes: new Uint8Array([0]) }; const foreignWorkspace = { ...values[0]!, request: { ...values[0]!.request, workspaceId: "foreign" } }; const foreignChannel = { ...values[0]!, request: { ...values[0]!.request, channelProfileId: "foreign" } }; for (const candidate of [[values[0]!], [values[0]!, values[0]!], [...values, values[0]!], [corrupt, values[1]!], [foreignWorkspace, values[1]!], [foreignChannel, values[1]!]]) await assert.rejects(() => useCase.execute(concatInput(candidate)), permanent("VIDEO_CONCAT_SEGMENT_INVALID")); assert.equal(calls, 0); });

test("media and temporal contract violations reject the produced master", async () => { const values = await segments(); const base = mediaFor(values); const variants: unknown[] = [{ ...base, codecName: "hevc" }, { ...base, profile: "Main" }, { ...base, width: 1280 }, { ...base, height: 720 }, { ...base, frameRate: "25/1" }, { ...base, timeBase: "1/1000" }, { ...base, audioStreamCount: 1 }, { ...base, durationMs: 5_000 }, { ...base, startTimeMs: 1 }, { ...base, frameCount: 59 }, { ...base, timeline: { ...base.timeline, packetDtsMonotonic: false } }, { ...base, timeline: { ...base.timeline, presentationContinuous: false } }, { ...base, timeline: { ...base.timeline, boundaries: [{ ...base.timeline.boundaries[0]!, observedFrameAfter: { index: 30, timestampTicks: 93_000, durationTicks: 3_000 }, deviationTicks: 3_000 }] } }, { ...base, timeline: { ...base.timeline, boundaries: [{ ...base.timeline.boundaries[0]!, observedFrameAfter: { index: 30, timestampTicks: 87_000, durationTicks: 3_000 }, deviationTicks: -3_000 }] } }]; for (const variant of variants) await assert.rejects(() => new ConcatenateVideoMaster({ async concatenate() { return { file: await fileBackedMaster(), media: variant as VideoMasterMediaProbeV1 }; } }, new Store()).execute(concatInput(values)), permanent("VIDEO_CONCAT_OUTPUT_INVALID")); });

test("uncertain acknowledgements reconcile; partial pairs complete once and retry without concat", async () => { const values = await segments(); const complete = new Store(); complete.throwAfterPut = true; const initial = await new ConcatenateVideoMaster(good({ calls: 0 }), complete).execute(concatInput(values)); assert.equal(initial.outcome, "REUSED"); for (const retained of [initial.mediaObjectKey, initial.manifestObjectKey]) { const partial = new Store(); partial.objects.set(retained, complete.objects.get(retained)!); const counter = { calls: 0 }; const useCase = new ConcatenateVideoMaster(good(counter), partial); const recovered = await useCase.execute(concatInput(values)); assert.equal(recovered.outcome, "REUSED"); assert.equal(counter.calls, 1); assert.equal(partial.objects.size, 2); await useCase.execute(concatInput(values)); assert.equal(counter.calls, 1); } });

test("concurrent deterministic producers converge on one immutable pair", async () => { const values = await segments(); const store = new Store(); const counter = { calls: 0 }; const useCase = new ConcatenateVideoMaster(good(counter), store); const [left, right] = await Promise.all([useCase.execute(concatInput(values)), useCase.execute(concatInput([...values].reverse()))]); assert.equal(left.masterIdentity.identity, right.masterIdentity.identity); assert.equal(left.manifest.contentHash, right.manifest.contentHash); assert.equal(store.objects.size, 2); assert(counter.calls >= 1 && counter.calls <= 2); });

test("a pre-promotion crash writes nothing and divergent existing bytes require reconciliation without concat", async () => { const values = await segments(); const empty = new Store(); await assert.rejects(() => new ConcatenateVideoMaster({ async concatenate() { throw new Error("crash"); } }, empty).execute(concatInput(values)), (error: unknown) => error instanceof VideoConcatError && error.code === "VIDEO_CONCAT_PROCESS_FAILED"); assert.equal(empty.objects.size, 0); const complete = new Store(); const created = await new ConcatenateVideoMaster(good({ calls: 0 }), complete).execute(concatInput(values)); const stored = complete.objects.get(created.mediaObjectKey)!; complete.objects.set(created.mediaObjectKey, { object: stored.object, bytes: new Uint8Array([0, 0, 0]) }); const counter = { calls: 0 }; await assert.rejects(() => new ConcatenateVideoMaster(good(counter), complete).execute(concatInput(values)), (error: unknown) => error instanceof VideoConcatError && error.code === "VIDEO_CONCAT_RECONCILIATION_REQUIRED" && error.classification === "RECONCILIATION_REQUIRED"); assert.equal(counter.calls, 0); });

test("safe keys hash valid hostile-looking tenant ids and stably reject control/oversize ids", async () => { const values = await segments(); let captured: VideoMasterIdentityV1 | undefined; await new ConcatenateVideoMaster({ async concatenate(input) { captured = input.identity; return { file: await fileBackedMaster(), media: mediaFor(input.segments) }; } }, new Store()).execute(concatInput(values)); const base = captured!; const seen = new Set<string>(); for (const tenant of ["space tenant", "slash/tenant", "..", "dot..dot"]) { const { schemaVersion: _schemaVersion, identity: _identity, ...payload } = base; const hostile = createVideoMasterIdentityV1({ ...payload, workspaceId: tenant, channelProfileId: `${tenant}-channel` }); const keys = videoMasterObjectKeysV1(hostile); assert.equal(keys.media.split("/").length, 7); assert(!keys.media.includes(tenant)); assert(!keys.media.includes("..")); assert(!seen.has(keys.media)); seen.add(keys.media); } for (const tenant of ["x".repeat(4_096), "control\u0001tenant"]) assert.throws(() => videoMasterObjectKeysV1({ ...base, workspaceId: tenant }), permanent("VIDEO_CONCAT_EVIDENCE_INVALID")); });

test("strict rehydration rejects recalculated adversarial manifests", async () => { const values = await segments(); const result = await new ConcatenateVideoMaster(good({ calls: 0 }), new Store()).execute(concatInput(values)); const original = structuredClone(result.manifest) as VideoMasterManifestV1; const variants: VideoMasterManifestV1[] = []; const mutate = (change: (draft: Record<string, unknown>) => void) => { const draft = structuredClone(original) as unknown as Record<string, unknown>; change(draft); delete draft.contentHash; variants.push({ ...draft, contentHash: hash(canonical(draft as Canonical)) } as unknown as VideoMasterManifestV1); }; mutate((draft) => { (draft.media as Record<string, unknown>).audioStreamCount = 1; }); mutate((draft) => { (draft.media as Record<string, unknown>).width = 1280; }); mutate((draft) => { (draft.media as Record<string, unknown>).frameCount = 59; }); mutate((draft) => { (draft.media as Record<string, unknown>).durationMs = 5_000; }); mutate((draft) => { (draft.media as Record<string, unknown>).startTimeMs = 1; }); mutate((draft) => { ((draft.media as Record<string, unknown>).timeline as Record<string, unknown>).presentationContinuous = false; }); mutate((draft) => { draft.outputSha256 = "f".repeat(64); }); mutate((draft) => { draft.unknown = true; }); const foreignIdentity = createVideoMasterIdentityV1({ ...original.identityContent, workspaceId: "foreign" }); mutate((draft) => { draft.identityContent = foreignIdentity; draft.masterIdentity = foreignIdentity.identity; }); for (const variant of variants) assert.throws(
  () => rehydrateVideoMasterManifestV1(variant, {
    identity: original.identityContent,
    sha256: original.outputSha256,
    sizeBytes: original.outputBytes,
  }),
  permanent("VIDEO_CONCAT_OBJECT_DIVERGENT"),
); });
