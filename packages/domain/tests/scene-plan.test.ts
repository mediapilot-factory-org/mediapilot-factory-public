import assert from "node:assert/strict";
import test from "node:test";

import { DomainError, planScenesV1 } from "../src/index.js";
import type { PlanScenesV1Input } from "../src/index.js";

const hash = "a".repeat(64);

function input(): PlanScenesV1Input {
  return {
    audioMaster: {
      generationId: "83000000-0000-4000-8000-000000000001",
      artifactId: "83000000-0000-4000-8000-000000000002",
      artifactSha256: hash,
      durationMs: 10_000,
    },
    narrativeTiming: {
      timingId: "83000000-0000-4000-8000-000000000003",
      timingHash: "b".repeat(64),
      scriptVersionId: "83000000-0000-4000-8000-000000000004",
      generationId: "83000000-0000-4000-8000-000000000001",
      artifactId: "83000000-0000-4000-8000-000000000002",
      durationMs: 10_000,
      units: [
        { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 2_000 },
        { scriptUnitId: "unit-2", position: 2, startMs: 2_000, endMs: 5_000 },
        { scriptUnitId: "unit-3", position: 3, startMs: 5_000, endMs: 7_000 },
        { scriptUnitId: "unit-4", position: 4, startMs: 7_000, endMs: 10_000 },
      ],
    },
  };
}

function invalid(action: () => unknown): void {
  assert.throws(action, (error: unknown) =>
    error instanceof DomainError && error.code === "SCENE_PLAN_INVALID",
  );
}

test("plans deterministic nominal scenes with exact Audio Master coverage", () => {
  const first = planScenesV1(input());
  const second = planScenesV1(input());

  assert.deepEqual(first, second);
  assert.deepEqual(first.scenes.map((scene) => scene.durationMs), [5_000, 5_000]);
  assert.ok(first.scenes.every((scene) => scene.durationException === null));
  assert.equal(first.scenes[0]?.startMs, 0);
  assert.equal(first.scenes.at(-1)?.endMs, first.audioMaster.durationMs);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.scenes));
});

test("uses only Narrative Timing boundaries without gaps or overlaps", () => {
  const plan = planScenesV1({
    ...input(),
    audioMaster: { ...input().audioMaster, durationMs: 8_000 },
    narrativeTiming: {
      ...input().narrativeTiming,
      durationMs: 8_000,
      units: [
        { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 3_000 },
        { scriptUnitId: "unit-2", position: 2, startMs: 3_000, endMs: 8_000 },
      ],
    },
  });

  assert.deepEqual(plan.scenes[0]?.narrativeUnitIds, ["unit-1", "unit-2"]);
  assert.equal(plan.scenes[0]?.startMs, 0);
  assert.equal(plan.scenes[0]?.endMs, 8_000);
  assert.equal(plan.scenes[0]?.durationException, "NARRATIVE_BOUNDARY_ABOVE_TARGET");
});

test("makes short and long narrative-boundary exceptions explicit", () => {
  const shortTail = planScenesV1({
    ...input(),
    audioMaster: { ...input().audioMaster, durationMs: 8_000 },
    narrativeTiming: {
      ...input().narrativeTiming,
      durationMs: 8_000,
      units: [
        { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 5_000 },
        { scriptUnitId: "unit-2", position: 2, startMs: 5_000, endMs: 8_000 },
      ],
    },
  });
  const longUnit = planScenesV1({
    ...input(),
    audioMaster: { ...input().audioMaster, durationMs: 12_000 },
    narrativeTiming: {
      ...input().narrativeTiming,
      durationMs: 12_000,
      units: [
        { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 8_000 },
        { scriptUnitId: "unit-2", position: 2, startMs: 8_000, endMs: 12_000 },
      ],
    },
  });

  assert.deepEqual(
    shortTail.scenes.map((scene) => [scene.durationMs, scene.durationException]),
    [
      [5_000, null],
      [3_000, "NARRATIVE_BOUNDARY_BELOW_TARGET"],
    ],
  );
  assert.deepEqual(
    longUnit.scenes.map((scene) => [scene.durationMs, scene.durationException]),
    [
      [8_000, "NARRATIVE_BOUNDARY_ABOVE_TARGET"],
      [4_000, null],
    ],
  );
});

test("rejects a too-short, incoherent, or incomplete Audio Master timing pair", () => {
  invalid(() => planScenesV1({
    ...input(),
    audioMaster: { ...input().audioMaster, durationMs: 3_999 },
    narrativeTiming: { ...input().narrativeTiming, durationMs: 3_999, units: [
      { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 3_999 },
    ] },
  }));
  invalid(() => planScenesV1({
    ...input(),
    narrativeTiming: { ...input().narrativeTiming, durationMs: 9_999 },
  }));
  invalid(() => planScenesV1({
    ...input(),
    narrativeTiming: {
      ...input().narrativeTiming,
      units: input().narrativeTiming.units.map((unit, index) =>
        index === 3 ? { ...unit, endMs: 9_999 } : unit,
      ),
    },
  }));
});
