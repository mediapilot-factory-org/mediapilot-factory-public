import assert from "node:assert/strict";
import test from "node:test";

import {
  computeSegmentFrameCountV1,
  DomainError,
  officialSegmentRenderPolicyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  rehydrateSegmentRenderPolicyV1,
  rehydrateVideoConcatPolicyV1,
  rehydrateVideoRenderProfileV1,
  selectSegmentMovementV1,
} from "../src/index.js";

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

test("publishes immutable canonical 1080p silent rendering policies", () => {
  assert.equal(officialVideoRenderProfileV1.width, 1920);
  assert.equal(officialVideoRenderProfileV1.height, 1080);
  assert.deepEqual(officialVideoRenderProfileV1.frameRate, { numerator: 30, denominator: 1 });
  assert.equal(officialVideoRenderProfileV1.audioPolicy, "FORBIDDEN");
  assert.equal(officialSegmentRenderPolicyV1.bounds.globalConcurrency, 1);
  assert.match(officialVideoRenderProfileV1.contentHash, /^[0-9a-f]{64}$/u);
  assert.match(officialSegmentRenderPolicyV1.contentHash, /^[0-9a-f]{64}$/u);
  assert(Object.isFrozen(officialVideoRenderProfileV1.frameRate));
  assert(Object.isFrozen(officialSegmentRenderPolicyV1.bounds));
  assert.strictEqual(rehydrateVideoRenderProfileV1(json(officialVideoRenderProfileV1)), officialVideoRenderProfileV1);
  assert.strictEqual(rehydrateSegmentRenderPolicyV1(json(officialSegmentRenderPolicyV1)), officialSegmentRenderPolicyV1);
  assert.strictEqual(rehydrateVideoConcatPolicyV1(json(officialVideoConcatPolicyV1)), officialVideoConcatPolicyV1);
});

test("assigns movement and frame count without randomness, locale, or clock", () => {
  assert.equal(selectSegmentMovementV1({ scenePosition: 1, templateOnly: false }), "STATIC");
  assert.equal(selectSegmentMovementV1({ scenePosition: 2, templateOnly: false }), "SLOW_ZOOM_IN");
  assert.equal(selectSegmentMovementV1({ scenePosition: 2, templateOnly: true }), "STATIC");
  assert.equal(computeSegmentFrameCountV1(250), 8);
  assert.equal(computeSegmentFrameCountV1(1_001), 31);
  assert.equal(computeSegmentFrameCountV1(30_000), 900);
});

test("strict rehydration rejects foreign properties, accessors, prototypes, sparse arrays, and non-finite numbers", () => {
  const foreign = { ...json(officialVideoRenderProfileV1), surprise: true };
  assert.throws(() => rehydrateVideoRenderProfileV1(foreign), DomainError);

  const accessor = json(officialVideoRenderProfileV1) as unknown as Record<string, unknown>;
  Object.defineProperty(accessor, "width", { enumerable: true, get: () => 1920 });
  assert.throws(() => rehydrateVideoRenderProfileV1(accessor), DomainError);

  const prototype = Object.assign(Object.create({ inherited: true }), json(officialVideoRenderProfileV1));
  assert.throws(() => rehydrateVideoRenderProfileV1(prototype), DomainError);

  const sparse = json(officialSegmentRenderPolicyV1) as unknown as { allowedMovements: string[] };
  sparse.allowedMovements = new Array(2);
  sparse.allowedMovements[1] = "SLOW_ZOOM_IN";
  assert.throws(() => rehydrateSegmentRenderPolicyV1(sparse), DomainError);

  const nonFinite = json(officialSegmentRenderPolicyV1) as unknown as { bounds: { maximumInputBytes: number } };
  nonFinite.bounds.maximumInputBytes = Number.POSITIVE_INFINITY;
  assert.throws(() => rehydrateSegmentRenderPolicyV1(nonFinite), DomainError);

  const concatAccessor = json(officialVideoConcatPolicyV1) as unknown as Record<string, unknown>;
  Object.defineProperty(concatAccessor, "strategy", { enumerable: true, get: () => "CONCAT_DEMUXER_STREAM_COPY" });
  assert.throws(() => rehydrateVideoConcatPolicyV1(concatAccessor), DomainError);
  assert.throws(() => rehydrateVideoConcatPolicyV1({ ...json(officialVideoConcatPolicyV1), unknown: true }), DomainError);
});

test("rejects durations and positions outside the published policy", () => {
  for (const durationMs of [0, 249, 30_001, 1.5, Number.NaN]) {
    assert.throws(() => computeSegmentFrameCountV1(durationMs), (error: unknown) => error instanceof DomainError && error.code === "VIDEO_RENDER_POLICY_INVALID");
  }
  assert.throws(() => selectSegmentMovementV1({ scenePosition: 0, templateOnly: false }), DomainError);
});
