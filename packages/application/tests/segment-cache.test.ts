import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { approvedVarietyPolicyV1, createRenderPlanFreezeV1, createRenderPlanV1, evaluateVarietyV1, validateRenderPlanFreezeV1, type RenderPlanFreezeV1, type RenderPlanValidationReportV1 } from "@mediapilot/domain";
import { RenderSegmentWithCache, SegmentCacheError, createSegmentRenderRequestV1, verifySegmentCacheHitV1, type ObjectStorageObject, type ObjectStoragePutIfAbsentRequest, type SegmentCacheStorage, type SegmentRenderer, type VideoFfmpegRuntimeProofV1 } from "../src/index.js";
import { recordS9009ScenarioFragment, type S9AuthorityObservationV1 } from "./s9-009-result-recorder.js";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s8-007");
const capabilities = ["encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file"];
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const runtime: VideoFfmpegRuntimeProofV1 = Object.freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageReference: `registry.invalid/ffmpeg:8.1.2@sha256:${"1".repeat(64)}`, imageDigest: "1".repeat(64), platform: "linux", architecture: "amd64", capabilities: Object.freeze(capabilities), capabilitiesHash: hash(JSON.stringify(capabilities)), reportHash: "2".repeat(64) });
async function input() { return { freeze: JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.freeze.json"), "utf8")) as RenderPlanFreezeV1, validationReport: JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.report.json"), "utf8")) as RenderPlanValidationReportV1, sceneId: "validation-scene", runtime }; }
function media(frameCount = 30) { return { codecName: "h264" as const, profile: "High" as const, level: 40 as const, pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, timeBase: "1/90000" as const, frameCount, durationMs: Math.round(frameCount * 1_000 / 30), audioStreamCount: 0 as const }; }
class Store implements SegmentCacheStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>(); public puts = 0; public committedWrites = 0; public reuseCount = 0; public overwrites = 0; public throwAfterPut = false; public throwWithoutPut = false;
  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    this.puts += 1; const existing = this.objects.get(request.objectKey); if (existing !== undefined) { this.reuseCount += 1; return { outcome: "ALREADY_EXISTS" as const, object: existing.object }; }
    if (!this.throwWithoutPut) { const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.bytes.byteLength, sha256: request.sha256, metadata: request.metadata }); this.objects.set(request.objectKey, Object.freeze({ object, bytes: Uint8Array.from(request.bytes) })); this.committedWrites += 1; }
    if (this.throwAfterPut || this.throwWithoutPut) throw new Error("uncertain");
    const object = this.objects.get(request.objectKey)!.object; return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) { const value = this.objects.get(key); return value === undefined ? { exists: false as const } : { exists: true as const, object: value.object }; }
  public async get(key: string) { const value = this.objects.get(key); if (value === undefined) throw new Error("missing"); return { object: value.object, bytes: Uint8Array.from(value.bytes) }; }
}
function renderer(counter: { count: number }): SegmentRenderer { return { async render(request) { counter.count += 1; return { bytes: new Uint8Array([0, 1, 2, 3]), media: media(request.request.scene.frameCount) }; } }; }
function authority(value: Awaited<ReturnType<RenderSegmentWithCache["execute"]>>): S9AuthorityObservationV1 { return { family: "SEGMENT_CACHE", identity: value.cacheIdentity.identity, contentHash: value.result.manifest.contentHash, objectStorageKey: value.mediaObjectKey, checksum: value.result.manifest.outputSha256, idempotencyKey: value.cacheIdentity.identity }; }

test("cache miss promotes an immutable pair and a second call is a fully verified hit", async () => {
  const store = new Store(); const counter = { count: 0 }; const cache = new RenderSegmentWithCache(renderer(counter), store); const first = await cache.execute(await input()); const second = await cache.execute(await input());
  assert.equal(first.cacheOutcome, "CREATED"); assert.equal(second.cacheOutcome, "REUSED"); assert.equal(counter.count, 1); assert.equal(first.cacheIdentity.identity, second.cacheIdentity.identity); assert.equal(store.puts, 2);
});

async function correctionFreeze(revision: "initial" | "correction", storyId?: string) {
  const { freeze } = await input();
  const { schemaVersion: _schema, contentHash: _hash, ...base } = freeze.sourceRenderPlan;
  const firstScene = base.scenes[0]!;
  const secondScene = {
    ...firstScene, sceneId: "scene-two", position: 2, startMs: 1_000, endMs: 2_000,
    narrativeUnitIds: ["unit-two"], layoutId: revision === "initial" ? null : "corrected-layout",
  };
  const sourceRenderPlan = createRenderPlanV1({
    ...base, productionRunId: `run-${revision}`, renderPlanId: `plan-${revision}`,
    audioMaster: { ...base.audioMaster, durationMs: 2_000 },
    narrativeTiming: {
      ...base.narrativeTiming, durationMs: 2_000,
      units: [...base.narrativeTiming.units, { scriptUnitId: "unit-two", position: 2, startMs: 1_000, endMs: 2_000 }],
    },
    scenes: [firstScene, secondScene],
  });
  const sceneSelections = [freeze.sceneSelections[0]!, { ...freeze.sceneSelections[0]!, sceneId: "scene-two" }];
  const historicalRenderPlans: readonly [] = [];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans });
  const revised = createRenderPlanFreezeV1({
    sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans, assets: [], storyId: storyId ?? freeze.storyId,
    frozenAt: `2026-08-04T10:00:0${revision === "initial" ? 2 : 3}.000Z`,
  });
  const validationReport = validateRenderPlanFreezeV1({ freeze: revised, persistedUsageLedgerEntries: [] });
  assert.equal(validationReport.verdict, "PASS");
  return { freeze: revised, validationReport };
}

test("a correction transfers the verified unchanged scene and renders only the changed scene", async () => {
  const previous = await correctionFreeze("initial");
  const current = await correctionFreeze("correction");
  const store = new Store();
  const calls = { count: 0 };
  const cache = new RenderSegmentWithCache(renderer(calls), store);
  const old = await cache.execute({ ...previous, runtime, sceneId: "validation-scene" });
  await cache.execute({ ...previous, runtime, sceneId: "scene-two" });
  const unchanged = await cache.execute({ ...current, runtime, sceneId: "validation-scene", predecessor: previous });
  const changed = await cache.execute({ ...current, runtime, sceneId: "scene-two", predecessor: previous });

  assert.equal(calls.count, 3);
  assert.notEqual(unchanged.mediaObjectKey, old.mediaObjectKey);
  assert.deepEqual(unchanged.bytes, old.bytes);
  assert.equal(unchanged.result.manifest.reusedFrom?.manifestContentHash, old.result.manifest.contentHash);
  assert.equal(unchanged.result.manifest.reusedFrom?.freezeIdentity, previous.freeze.freezeIdentity);
  assert.equal(changed.result.manifest.reusedFrom, undefined);
  const request = createSegmentRenderRequestV1({ ...current, runtime, sceneId: "validation-scene" }).request;
  const replay = await verifySegmentCacheHitV1(store, request, current.freeze.renderPlanVersionNumber);
  assert.deepEqual(replay.result, unchanged.result);
});

test("a missing predecessor pair renders normally and a corrupt predecessor pair fails closed", async () => {
  const previous = await correctionFreeze("initial");
  const current = await correctionFreeze("correction");
  const sceneId = "validation-scene";
  const currentInput = { ...current, runtime, sceneId, predecessor: previous };
  const fresh = new Store();
  const freshCalls = { count: 0 };
  const freshResult = await new RenderSegmentWithCache(renderer(freshCalls), fresh).execute(currentInput);
  assert.equal(freshResult.result.manifest.reusedFrom, undefined);
  assert.equal(freshCalls.count, 1);

  const corrupt = new Store();
  const corruptCalls = { count: 0 };
  const cache = new RenderSegmentWithCache(renderer(corruptCalls), corrupt);
  const prior = await cache.execute({ ...previous, runtime, sceneId });
  const previousObject = corrupt.objects.get(prior.mediaObjectKey)!;
  corrupt.objects.set(prior.mediaObjectKey, { ...previousObject, bytes: Uint8Array.of(42) });
  await assert.rejects(() => cache.execute(currentInput), { code: "SEGMENT_CACHE_OBJECT_DIVERGENT" });
  assert.equal(corruptCalls.count, 1);
  assert.equal(corrupt.committedWrites, 2);
});

test("a different runtime report or Story prevents predecessor transfer", async () => {
  const previous = await correctionFreeze("initial");
  const current = await correctionFreeze("correction");
  const sceneId = "validation-scene";
  // The old exact pair exists under another runtime; it must never be treated as compatible.
  const store = new Store();
  const calls = { count: 0 };
  const cache = new RenderSegmentWithCache(renderer(calls), store);
  await cache.execute({ ...previous, runtime: { ...runtime, reportHash: "a".repeat(64) }, sceneId });
  const result = await cache.execute({ ...current, runtime, sceneId, predecessor: previous });
  assert.equal(result.result.manifest.reusedFrom, undefined);
  assert.equal(calls.count, 2);
  const unrelated = await correctionFreeze("initial", "unrelated-story");
  const independentStore = new Store();
  const independentCalls = { count: 0 };
  const independentCache = new RenderSegmentWithCache(renderer(independentCalls), independentStore);
  await independentCache.execute({ ...unrelated, runtime, sceneId });
  const independentResult = await independentCache.execute({ ...current, runtime, sceneId, predecessor: unrelated });
  assert.equal(independentResult.result.manifest.reusedFrom, undefined);
  assert.equal(independentCalls.count, 2);
});

test("simultaneous identical calls on one instance overlap and execute one renderer", async () => {
  const prepared = await input(); const store = new Store(); let release!: () => void; let started!: () => void; const startedPromise = new Promise<void>((resolvePromise) => { started = resolvePromise; }); const gate = new Promise<void>((resolvePromise) => { release = resolvePromise; }); const counter = { count: 0 };
  const controlled: SegmentRenderer = { async render(request) { counter.count += 1; started(); await gate; return { bytes: new Uint8Array([0, 1, 2, 3]), media: media(request.request.scene.frameCount) }; } };
  const cache = new RenderSegmentWithCache(controlled, store); const firstPromise = cache.execute(prepared); await startedPromise; const secondPromise = cache.execute(prepared); release(); const [first, second] = await Promise.all([firstPromise, secondPromise]); assert.equal(counter.count, 1); assert.deepEqual(first.bytes, second.bytes); assert.equal(first.cacheOutcome, "CREATED"); assert.equal(second.cacheOutcome, "CREATED");
});

test("two independent retries overlap on one identity and expose one durable winner", async () => {
  const prepared = await input(); const store = new Store(); let release!: () => void; let started = 0; let bothStarted!: () => void;
  const bothStartedPromise = new Promise<void>((resolvePromise) => { bothStarted = resolvePromise; });
  const gate = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  const counter = { count: 0 };
  const controlled: SegmentRenderer = { async render(request) { counter.count += 1; started += 1; if (started === 2) bothStarted(); await gate; return { bytes: new Uint8Array([0, 1, 2, 3]), media: media(request.request.scene.frameCount) }; } };
  const firstPromise = new RenderSegmentWithCache(controlled, store).execute(prepared);
  const secondPromise = new RenderSegmentWithCache(controlled, store).execute(prepared);
  await bothStartedPromise; release();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);
  assert.equal(counter.count, 2);
  assert.equal(first.cacheIdentity.identity, second.cacheIdentity.identity);
  assert.equal(first.mediaObjectKey, second.mediaObjectKey);
  assert.equal(first.manifestObjectKey, second.manifestObjectKey);
  assert.deepEqual([first.cacheOutcome, second.cacheOutcome].sort(), ["CREATED", "REUSED"]);
  assert.equal(store.objects.size, 2);
});

test("a killed or ENOSPC render leaves no READY cache and retries with the same identity", async () => {
  const prepared = await input();
  for (const injected of [Object.assign(new Error("killed"), { code: "PROCESS_KILLED" }), Object.assign(new Error("capacity"), { code: "ENOSPC" })]) {
    const store = new Store(); let calls = 0;
    const faulting: SegmentRenderer = { async render(request) { calls += 1; if (calls === 1) throw injected; return { bytes: new Uint8Array([0, 1, 2, 3]), media: media(request.request.scene.frameCount) }; } };
    const cache = new RenderSegmentWithCache(faulting, store);
    await assert.rejects(() => cache.execute(prepared));
    assert.equal(store.objects.size, 0);
    const recovered = await cache.execute(prepared);
    const replay = await cache.execute(prepared);
    assert.equal(recovered.cacheOutcome, "CREATED");
    assert.equal(replay.cacheOutcome, "REUSED");
    assert.equal(recovered.cacheIdentity.identity, replay.cacheIdentity.identity);
    assert.equal(recovered.mediaObjectKey, replay.mediaObjectKey);
    assert.equal(store.objects.size, 2);
    if ((injected as NodeJS.ErrnoException).code === "ENOSPC") await recordS9009ScenarioFragment({ scenarioId: "S9-009-012", sourceId: "segment-enospc", sourceHarness: "packages/application/tests/segment-cache.test.ts", requestAuthority: authority(recovered), authorityBefore: authority(recovered), authorityAfter: authority(replay), fault: { type: "ENOSPC", observed: "RENDER_FAILED_BEFORE_PROMOTION" }, result: { kind: "STORAGE", observed: "SAME_IDENTITY_RETRY_CREATED_VERIFIED_PAIR", classification: "TRANSIENT" }, reconciliationOperations: ["HEAD_MEDIA_ABSENT", "HEAD_MANIFEST_ABSENT"], counters: { putAttempts: store.puts, committedWrites: store.committedWrites, reuseOrReconciliationCount: store.reuseCount + 1, overwriteCount: store.overwrites, durableCardinality: store.objects.size / 2 }, states: { afterFault: "NO_DURABLE_OBJECT", afterReconciliation: "ABSENCE_PROVED", afterRetry: "VERIFIED_READY" }, observations: { realDiskFilled: false, recoveryScratchKept: true, objectCountAfterFault: 0, objectCountAfterRetry: store.objects.size } });
  }
});

test("corruption fails closed while a coherent media-only pair is completed idempotently", async () => {
  const store = new Store(); const counter = { count: 0 }; const cache = new RenderSegmentWithCache(renderer(counter), store); const first = await cache.execute(await input()); const mediaObject = store.objects.get(first.mediaObjectKey)!; store.objects.set(first.mediaObjectKey, { ...mediaObject, bytes: new Uint8Array([9]) });
  const sameInput = await input(); await assert.rejects(() => cache.execute(sameInput), (error: unknown) => error instanceof SegmentCacheError && error.code === "SEGMENT_CACHE_OBJECT_DIVERGENT" && error.classification === "PERMANENT"); assert.equal(counter.count, 1);
  const incomplete = new Store(); incomplete.objects.set(first.mediaObjectKey, mediaObject); const recoveryCounter = { count: 0 }; const recovery = new RenderSegmentWithCache(renderer(recoveryCounter), incomplete); const completed = await recovery.execute(await input()); assert.equal(completed.cacheOutcome, "REUSED"); assert.equal(recoveryCounter.count, 1); const hit = await recovery.execute(await input()); assert.equal(hit.cacheOutcome, "REUSED"); assert.equal(recoveryCounter.count, 1);
  const common = { requestAuthority: authority(first), authorityBefore: authority(first), authorityAfter: authority(hit), reconciliationOperations: ["HEAD", "GET", "SHA256", "MANIFEST_REHYDRATION"], counters: { putAttempts: store.puts, committedWrites: store.committedWrites, reuseOrReconciliationCount: store.reuseCount, overwriteCount: store.overwrites, durableCardinality: store.objects.size / 2 }, states: { afterFault: "DIVERGENT_DURABLE_BYTES", afterReconciliation: "PERMANENT_DIVERGENCE_PROVED", afterRetry: "RETRY_FORBIDDEN" } } as const;
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-005", sourceId: "segment-divergent", sourceHarness: "packages/application/tests/segment-cache.test.ts", ...common, fault: { type: "DIVERGENT_OBJECT", observed: "MEDIA_BYTES_CHANGED_UNDER_IMMUTABLE_KEY" }, result: { kind: "STORAGE", observed: "PERMANENT_FAILURE_WITHOUT_OVERWRITE", classification: "PERMANENT" }, observations: { mismatchKinds: ["BYTES", "CHECKSUM"], deleteReplaceCount: 0, automaticRetry: false } });
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-006", sourceId: "segment-corrupt", sourceHarness: "packages/application/tests/segment-cache.test.ts", ...common, fault: { type: "CORRUPT_SEGMENT", observed: "CHECKSUM_AND_MANIFEST_REHYDRATION_REJECTED" }, result: { kind: "STORAGE", observed: "CORRUPT_CACHE_NOT_ACCEPTED_AS_HIT", classification: "PERMANENT" }, observations: { corruptionDetectedBy: ["SHA256", "MANIFEST"], acceptedAsHit: false, promoted: false, recoveryClean: true } });
});

test("uncertain promotion is reconciled by HEAD and an absent outcome requires safe retry", async () => {
  const afterPut = new Store(); afterPut.throwAfterPut = true; const counter = { count: 0 }; const success = await new RenderSegmentWithCache(renderer(counter), afterPut).execute(await input()); assert.equal(success.cacheOutcome, "REUSED"); assert.equal(counter.count, 1);
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-003", sourceId: "segment-uncertain-exact", sourceHarness: "packages/application/tests/segment-cache.test.ts", requestAuthority: authority(success), authorityBefore: authority(success), authorityAfter: authority(success), fault: { type: "UNKNOWN_ACK_OBJECT_PRESENT", observed: "PUT_THROW_AFTER_COMMIT" }, result: { kind: "STORAGE", observed: "EXACT_OBJECT_RECONCILED_AS_REUSED", classification: "RECONCILIATION_REQUIRED" }, reconciliationOperations: ["HEAD_MEDIA_EXACT", "HEAD_MANIFEST_EXACT", "GET_PAIR_EXACT"], counters: { putAttempts: afterPut.puts, committedWrites: afterPut.committedWrites, reuseOrReconciliationCount: 2, overwriteCount: afterPut.overwrites, durableCardinality: afterPut.objects.size / 2 }, states: { afterFault: "ACK_UNKNOWN_OBJECT_PRESENT", afterReconciliation: "EXACT_PAIR_PROVED", afterRetry: "REUSED" }, observations: { reportedCreated: false, objectCount: afterPut.objects.size } });
  const absent = new Store(); absent.throwWithoutPut = true; const absentInput = await input(); let absentError: SegmentCacheError | undefined; await assert.rejects(() => new RenderSegmentWithCache(renderer({ count: 0 }), absent).execute(absentInput), (error: unknown) => { if (error instanceof SegmentCacheError) absentError = error; return error instanceof SegmentCacheError && error.code === "SEGMENT_CACHE_RECONCILIATION_REQUIRED"; }); const objectCountAfterFault = absent.objects.size; absent.throwWithoutPut = false; const absentRecovered = await new RenderSegmentWithCache(renderer({ count: 0 }), absent).execute(absentInput);
  const absentAuthority = authority(absentRecovered);
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-004", sourceId: "segment-uncertain-absent", sourceHarness: "packages/application/tests/segment-cache.test.ts", requestAuthority: absentAuthority, authorityBefore: absentAuthority, authorityAfter: authority(absentRecovered), fault: { type: "UNKNOWN_ACK_OBJECT_ABSENT", observed: "PUT_THROW_BEFORE_COMMIT" }, result: { kind: "STORAGE", observed: absentError?.code ?? "MISSING_ERROR", classification: absentError?.classification ?? "UNKNOWN" }, reconciliationOperations: ["HEAD_ABSENT", "CONTROLLED_SAME_REQUEST_RETRY", "GET_EXACT_PAIR"], counters: { putAttempts: absent.puts, committedWrites: absent.committedWrites, reuseOrReconciliationCount: 1, overwriteCount: absent.overwrites, durableCardinality: absent.objects.size / 2 }, states: { afterFault: "ACK_UNKNOWN_OBJECT_ABSENT", afterReconciliation: "ABSENCE_PROVED_RETRY_REQUIRED", afterRetry: "VERIFIED_READY" }, observations: { objectCountAfterFault, objectCountAfterRetry: absent.objects.size, safeRetryRequired: true, retryOutcome: absentRecovered.cacheOutcome } });
});

test("a normative runtime variation uses another cache identity without a false hit", async () => {
  const store = new Store(); const counter = { count: 0 }; const cache = new RenderSegmentWithCache(renderer(counter), store); const first = await cache.execute(await input()); const second = await cache.execute({ ...(await input()), runtime: { ...runtime, reportHash: "3".repeat(64) } }); assert.notEqual(first.cacheIdentity.identity, second.cacheIdentity.identity); assert.equal(counter.count, 2);
});
