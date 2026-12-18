import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import type { RenderPlanFreezeV1, RenderPlanValidationReportV1 } from "@mediapilot/domain";
import { RenderSegmentWithCache, SegmentCacheError, type ObjectStorageObject, type ObjectStoragePutIfAbsentRequest, type SegmentCacheStorage, type SegmentManifestV1, type SegmentRenderer, type VideoFfmpegRuntimeProofV1 } from "../src/index.js";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s8-007");
const capabilities = ["encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file"];
const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const runtime: VideoFfmpegRuntimeProofV1 = Object.freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageReference: `registry.invalid/ffmpeg:8.1.2@sha256:${"1".repeat(64)}`, imageDigest: "1".repeat(64), platform: "linux", architecture: "amd64", capabilities: Object.freeze(capabilities), capabilitiesHash: sha256(JSON.stringify(capabilities)), reportHash: "2".repeat(64) });
async function renderInput() { return { freeze: JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.freeze.json"), "utf8")) as RenderPlanFreezeV1, validationReport: JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.report.json"), "utf8")) as RenderPlanValidationReportV1, sceneId: "validation-scene", runtime }; }
function media(frameCount: number) { return { codecName: "h264" as const, profile: "High" as const, level: 40 as const, pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, timeBase: "1/90000" as const, frameCount, durationMs: Math.round(frameCount * 1_000 / 30), audioStreamCount: 0 as const }; }
function canonical(value: unknown): string { if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") return JSON.stringify(value); if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`; }
function rehash(manifest: SegmentManifestV1, mutate: (payload: Record<string, unknown>) => void): Uint8Array { const { contentHash: _ignored, ...payload } = structuredClone(manifest); mutate(payload); const rebuilt = { ...payload, contentHash: sha256(canonical(payload)) }; return new TextEncoder().encode(canonical(rebuilt)); }

class Barrier { private count = 0; private release!: () => void; private readonly promise = new Promise<void>((resolvePromise) => { this.release = resolvePromise; }); public constructor(private readonly parties: number) {} public async wait() { this.count += 1; if (this.count === this.parties) this.release(); await this.promise; } }

class ConcurrentStore implements SegmentCacheStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>(); public readonly outcomes: string[] = []; public overwrites = 0; public mediaBarrier?: Barrier; public winnerFirstByte?: number;
  private winnerReady!: () => void; private readonly winnerPromise = new Promise<void>((resolvePromise) => { this.winnerReady = resolvePromise; });
  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    const mediaObject = request.objectKey.endsWith("/segment.mp4"); if (mediaObject && this.mediaBarrier !== undefined) await this.mediaBarrier.wait(); if (mediaObject && this.winnerFirstByte !== undefined && request.bytes[0] !== this.winnerFirstByte) await this.winnerPromise;
    const existing = this.objects.get(request.objectKey); if (existing !== undefined) { this.outcomes.push(`ALREADY_EXISTS:${request.objectKey}`); return { outcome: "ALREADY_EXISTS" as const, object: existing.object }; }
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.bytes.byteLength, sha256: request.sha256, metadata: request.metadata }); this.objects.set(request.objectKey, Object.freeze({ object, bytes: Uint8Array.from(request.bytes) })); this.outcomes.push(`CREATED:${request.objectKey}`); if (mediaObject && request.bytes[0] === this.winnerFirstByte) this.winnerReady(); return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) { const value = this.objects.get(key); return value === undefined ? { exists: false as const } : { exists: true as const, object: value.object }; }
  public async get(key: string) { const value = this.objects.get(key); if (value === undefined) throw new Error("missing"); return { object: value.object, bytes: Uint8Array.from(value.bytes) }; }
  public copy(key: string, source: ConcurrentStore) { const value = source.objects.get(key)!; this.objects.set(key, Object.freeze({ object: value.object, bytes: Uint8Array.from(value.bytes) })); }
  public replace(key: string, bytes: Uint8Array) { const previous = this.objects.get(key)!; const checksum = sha256(bytes); const object = Object.freeze({ ...previous.object, sizeBytes: bytes.byteLength, sha256: checksum, metadata: Object.freeze({ ...previous.object.metadata, sha256: checksum }) }); this.objects.set(key, Object.freeze({ object, bytes: Uint8Array.from(bytes) })); }
}
function renderer(counter: { count: number }, bytes: Uint8Array, barrier?: Barrier): SegmentRenderer { return { async render(input) { counter.count += 1; if (barrier !== undefined) await barrier.wait(); return { bytes: Uint8Array.from(bytes), media: media(input.request.scene.frameCount) }; } }; }
function isPermanent(error: unknown) { return error instanceof SegmentCacheError && error.code === "SEGMENT_CACHE_OBJECT_DIVERGENT" && error.classification === "PERMANENT"; }

test("two cache instances race through a real CREATED/ALREADY_EXISTS outcome without overwrite", async () => {
  const prepared = await renderInput(); const renderBarrier = new Barrier(2); const store = new ConcurrentStore(); store.mediaBarrier = new Barrier(2); const firstCount = { count: 0 }; const secondCount = { count: 0 }; const bytes = new Uint8Array([0, 1, 2, 3]);
  const first = new RenderSegmentWithCache(renderer(firstCount, bytes, renderBarrier), store); const second = new RenderSegmentWithCache(renderer(secondCount, bytes, renderBarrier), store); const [left, right] = await Promise.all([first.execute(prepared), second.execute(prepared)]);
  assert.equal(firstCount.count, 1); assert.equal(secondCount.count, 1); assert(store.outcomes.some((value) => value.startsWith("CREATED:"))); assert(store.outcomes.some((value) => value.startsWith("ALREADY_EXISTS:"))); assert.deepEqual(left.bytes, right.bytes); assert.equal(store.objects.size, 2); assert.equal(store.overwrites, 0);
  const canonicalHit = await new RenderSegmentWithCache(renderer({ count: 0 }, bytes), store).execute(prepared); assert.equal(canonicalHit.cacheOutcome, "REUSED"); assert.deepEqual(canonicalHit.bytes, bytes);
});

test("a divergent producer under the same key fails permanently and cannot overwrite the winner", async () => {
  const prepared = await renderInput(); const renderBarrier = new Barrier(2); const store = new ConcurrentStore(); store.mediaBarrier = new Barrier(2); store.winnerFirstByte = 0; const winnerBytes = new Uint8Array([0, 1, 2, 3]);
  const winner = new RenderSegmentWithCache(renderer({ count: 0 }, winnerBytes, renderBarrier), store); const divergent = new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([9, 8, 7, 6]), renderBarrier), store); const settled = await Promise.allSettled([winner.execute(prepared), divergent.execute(prepared)]);
  const success = settled.find((value) => value.status === "fulfilled"); const failure = settled.find((value) => value.status === "rejected"); assert(success?.status === "fulfilled"); assert(failure?.status === "rejected"); assert(isPermanent(failure.reason)); assert.deepEqual(success.value.bytes, winnerBytes); assert.equal(store.objects.size, 2); assert.equal(store.overwrites, 0);
});

test("media-only and manifest-only recovery complete once and the next retry is a renderer-free hit", async () => {
  const prepared = await renderInput(); const complete = new ConcurrentStore(); const initial = await new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([0, 1, 2, 3])), complete).execute(prepared);
  for (const retained of [initial.mediaObjectKey, initial.manifestObjectKey]) { const partial = new ConcurrentStore(); partial.copy(retained, complete); const counter = { count: 0 }; const cache = new RenderSegmentWithCache(renderer(counter, initial.bytes), partial); const recovered = await cache.execute(prepared); assert.equal(recovered.cacheOutcome, "REUSED"); assert.equal(counter.count, 1); assert.equal(partial.objects.size, 2); const hit = await cache.execute(prepared); assert.equal(hit.cacheOutcome, "REUSED"); assert.equal(counter.count, 1); }
});

test("divergent media-only and manifest-only objects fail permanently without adding another object", async () => {
  const prepared = await renderInput(); const complete = new ConcurrentStore(); const initial = await new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([0, 1, 2, 3])), complete).execute(prepared);
  const mediaOnly = new ConcurrentStore(); mediaOnly.copy(initial.mediaObjectKey, complete); await assert.rejects(() => new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([9, 8, 7, 6])), mediaOnly).execute(prepared), isPermanent); assert.equal(mediaOnly.objects.size, 1);
  const manifestOnly = new ConcurrentStore(); manifestOnly.copy(initial.manifestObjectKey, complete); await assert.rejects(() => new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([9, 8, 7, 6])), manifestOnly).execute(prepared), isPermanent); assert.equal(manifestOnly.objects.size, 1);
});

test("canonical self-hashed manifest attacks and forged media bytes fail permanently", async () => {
  const prepared = await renderInput(); const complete = new ConcurrentStore(); const initial = await new RenderSegmentWithCache(renderer({ count: 0 }, new Uint8Array([0, 1, 2, 3])), complete).execute(prepared); const manifest = JSON.parse(new TextDecoder().decode(complete.objects.get(initial.manifestObjectKey)!.bytes)) as SegmentManifestV1;
  const mutations: Array<(payload: Record<string, unknown>) => void> = [
    (payload) => { payload.requestContentHash = "3".repeat(64); },
    (payload) => { const proof = payload.media as Record<string, unknown>; proof.frameCount = (proof.frameCount as number) + 1; proof.durationMs = Math.round((proof.frameCount as number) * 1_000 / 30); },
    (payload) => { const proof = payload.media as Record<string, unknown>; proof.durationMs = (proof.durationMs as number) + 35; },
    (payload) => { (payload.media as Record<string, unknown>).width = 1280; },
    (payload) => { payload.runtimeReportHash = "3".repeat(64); },
  ];
  for (const mutate of mutations) { const attacked = new ConcurrentStore(); attacked.copy(initial.mediaObjectKey, complete); attacked.copy(initial.manifestObjectKey, complete); attacked.replace(initial.manifestObjectKey, rehash(manifest, mutate)); await assert.rejects(() => new RenderSegmentWithCache(renderer({ count: 0 }, initial.bytes), attacked).execute(prepared), isPermanent); }
  const mediaAttack = new ConcurrentStore(); mediaAttack.copy(initial.mediaObjectKey, complete); mediaAttack.copy(initial.manifestObjectKey, complete); mediaAttack.replace(initial.mediaObjectKey, new Uint8Array([9, 8, 7, 6])); await assert.rejects(() => new RenderSegmentWithCache(renderer({ count: 0 }, initial.bytes), mediaAttack).execute(prepared), isPermanent);
});
