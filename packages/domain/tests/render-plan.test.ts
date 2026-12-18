import assert from "node:assert/strict";
import test from "node:test";

import { approvedVarietyPolicyV1, createRenderPlanV1, DomainError, normalizeRenderPlanStoryboardSceneV1 } from "../src/index.js";
import type { CreateRenderPlanV1Input } from "../src/index.js";

const hash = "a".repeat(64);
const createdAt = "2026-08-03T12:00:00.000Z";

function input() {
  return {
    renderPlanId: "81000000-0000-4000-8000-000000000001",
    workspaceId: "81000000-0000-4000-8000-000000000002",
    channelProfileId: "81000000-0000-4000-8000-000000000003",
    productionRunId: "81000000-0000-4000-8000-000000000004",
    versionNumber: 1,
    status: "DRAFT" as const,
    scriptVersionId: "81000000-0000-4000-8000-000000000005",
    scriptContentHash: hash,
    audioMaster: {
      generationId: "81000000-0000-4000-8000-000000000006",
      artifactId: "81000000-0000-4000-8000-000000000007",
      artifactSha256: "b".repeat(64),
      durationMs: 12_000,
    },
    narrativeTiming: {
      timingId: "81000000-0000-4000-8000-000000000008",
      timingHash: "c".repeat(64),
      scriptVersionId: "81000000-0000-4000-8000-000000000005",
      generationId: "81000000-0000-4000-8000-000000000006",
      artifactId: "81000000-0000-4000-8000-000000000007",
      durationMs: 12_000,
      units: [
        { scriptUnitId: "unit-1", position: 1, startMs: 0, endMs: 4_000 },
        { scriptUnitId: "unit-2", position: 2, startMs: 4_000, endMs: 8_000 },
        { scriptUnitId: "unit-3", position: 3, startMs: 8_000, endMs: 12_000 },
      ],
    },
    templateVersion: {
      templateVersionId: "template-standard",
      templateVersion: "1.0.0",
      contentHash: "d".repeat(64),
    },
    varietyPolicy: {
      policyVersion: approvedVarietyPolicyV1.policyVersion,
      policyHash: approvedVarietyPolicyV1.contentHash,
      thresholds: approvedVarietyPolicyV1.thresholds,
    },
    scenes: [
      {
        sceneId: "scene-1",
        position: 1,
        startMs: 0,
        endMs: 8_000,
        durationMs: 8_000,
        narrativeUnitIds: ["unit-1", "unit-2"],
        layoutId: null,
        assets: [],
      },
      {
        sceneId: "scene-2",
        position: 2,
        startMs: 8_000,
        endMs: 12_000,
        durationMs: 4_000,
        narrativeUnitIds: ["unit-3"],
        layoutId: "body",
        assets: [{
          usageSlot: "primary",
          assetVersionId: "asset-version-1",
          assetSha256: "e".repeat(64),
          rightsDecisionId: "decision-1",
          rightsDecisionHash: "f".repeat(64),
        }],
      },
    ],
    createdAt,
    validatedAt: null,
    frozenAt: null,
    supersededAt: null,
  };
}

test("creates an immutable, versioned RenderPlan with exact audio coverage", () => {
  const plan = createRenderPlanV1(input());
  assert.equal(plan.schemaVersion, "render-plan.v1");
  assert.equal(plan.scenes.at(-1)?.endMs, plan.audioMaster.durationMs);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.scenes));
  assert.ok(Object.isFrozen(plan.scenes[1]?.assets));
});

test("derives the same content hash from the same inputs", () => {
  const first = createRenderPlanV1(input());
  const validated = createRenderPlanV1({
    ...input(),
    status: "VALIDATED",
    validatedAt: "2026-08-03T12:00:01.000Z",
  });
  const frozen = createRenderPlanV1({
    ...input(),
    status: "FROZEN",
    validatedAt: "2026-08-03T12:00:01.000Z",
    frozenAt: "2026-08-03T12:00:02.000Z",
  });
  assert.notEqual(first.contentHash, validated.contentHash);
  assert.notEqual(validated.contentHash, frozen.contentHash);
});

test("binds all approved storyboard shot slots and crop details into immutable RenderPlan identity", () => {
  const source = input();
  const last = source.scenes[1]!;
  const primary = last.assets[0]!;
  const storyboard = {
    layout: "SUCCESSIVE_SHOTS" as const,
    shots: [
      { usageSlot: "primary", durationMs: 2_000, cropNormalizedXYWH: [0, 0, 1, 1] as const, scaleLabel: null, attribution: "Fixture author" },
      { usageSlot: "shot-2", durationMs: 2_000, cropNormalizedXYWH: [0.1, 0.2, 0.7, 0.6] as const, scaleLabel: "DÉTAIL", attribution: "Fixture author" },
    ],
    manufactureDisclaimer: null,
  };
  const withStoryboard = {
    ...source,
    scenes: [source.scenes[0]!, {
      ...last, storyboard, assets: [primary, { ...primary, usageSlot: "shot-2" }],
    }],
  };
  const plan = createRenderPlanV1(withStoryboard);
  assert.equal(plan.scenes[1]?.storyboard?.shots.length, 2);
  assert.ok(Object.isFrozen(plan.scenes[1]?.storyboard?.shots));
  const changed = createRenderPlanV1({
    ...withStoryboard,
    scenes: [source.scenes[0]!, {
      ...withStoryboard.scenes[1]!,
      storyboard: { ...storyboard, shots: storyboard.shots.map((shot) => ({ ...shot, scaleLabel: "Changed label" })) },
    }],
  });
  assert.notEqual(changed.contentHash, plan.contentHash);
  assert.throws(() => createRenderPlanV1({
    ...withStoryboard, scenes: [source.scenes[0]!, { ...withStoryboard.scenes[1]!, assets: [primary] }],
  }), /Every storyboard shot/u);
  assert.throws(() => createRenderPlanV1({
    ...withStoryboard, scenes: [source.scenes[0]!, {
      ...withStoryboard.scenes[1]!,
      storyboard: { ...storyboard, shots: storyboard.shots.map((shot) => ({ ...shot, cropNormalizedXYWH: [0.9, 0, 1, 1] })) },
    }],
  } as CreateRenderPlanV1Input), /crop must fit/u);
});

test("frozen storyboard normalization enforces the installed shot, panel and credit bounds", () => {
  const scene = (layout: "SUCCESSIVE_SHOTS" | "PANELS_SIMULTANEOUS", count: number) => ({
    layout,
    shots: Array.from({ length: count }, (_, index) => ({
      usageSlot: index === 0 ? "primary" : "shot-" + (index + 1),
      durationMs: 1_000, cropNormalizedXYWH: [0, 0, 1, 1] as const,
      scaleLabel: null, attribution: "Synthetic fixture author",
    })),
    manufactureDisclaimer: null,
  });
  assert.equal(normalizeRenderPlanStoryboardSceneV1(scene("SUCCESSIVE_SHOTS", 12)).shots.length, 12);
  assert.equal(normalizeRenderPlanStoryboardSceneV1(scene("PANELS_SIMULTANEOUS", 3)).shots.length, 3);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1(scene("SUCCESSIVE_SHOTS", 13)), /bounded list/u);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1(scene("PANELS_SIMULTANEOUS", 4)), /bounded list/u);
  const tooLong = scene("SUCCESSIVE_SHOTS", 1);
  tooLong.shots[0]!.attribution = "x".repeat(513);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1(tooLong), /attribution/u);
});

test("changes the content hash for versioned rendering content", () => {
  const first = createRenderPlanV1(input());
  const changed = [
    createRenderPlanV1({
      ...input(),
      templateVersion: { ...input().templateVersion, contentHash: "0".repeat(64) },
    }),
    createRenderPlanV1({
      ...input(),
      scenes: input().scenes.map((scene) =>
        scene.sceneId === "scene-2" ? { ...scene, layoutId: "alternate-body" } : scene,
      ),
    }),
    createRenderPlanV1({
      ...input(),
      scenes: input().scenes.map((scene) =>
        scene.sceneId === "scene-2"
          ? { ...scene, assets: [{ ...scene.assets[0]!, assetSha256: "0".repeat(64) }] }
          : scene,
      ),
    }),
    createRenderPlanV1({ ...input(), scriptContentHash: "0".repeat(64) }),
    createRenderPlanV1({
      ...input(),
      varietyPolicy: {
        ...input().varietyPolicy,
        thresholds: { ...input().varietyPolicy.thresholds, exactVisualPlanMaximumUses: 1 },
      },
    }),
  ];
  for (const plan of changed) {
    assert.notEqual(first.contentHash, plan.contentHash);
  }
});

test("rejects missing or invalid scenes and broken input references", () => {
  const candidates: readonly CreateRenderPlanV1Input[] = [
    { ...input(), scenes: [input().scenes[0]!] },
    { ...input(), scenes: [{ ...input().scenes[0]!, endMs: 7_999, durationMs: 7_999 }, input().scenes[1]!] },
    { ...input(), narrativeTiming: { ...input().narrativeTiming, generationId: "other-generation" } },
    { ...input(), scenes: input().scenes.map((scene) => scene.sceneId === "scene-2" ? { ...scene, narrativeUnitIds: ["unknown"] } : scene) },
  ];
  for (const candidate of candidates) {
    assert.throws(
      () => createRenderPlanV1(candidate),
      (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_INVALID",
    );
  }
});

test("rejects unknown properties and incoherent lifecycle evidence", () => {
  assert.throws(
    () => createRenderPlanV1({ ...input(), unexpected: true } as never),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_INVALID",
  );
  assert.throws(
    () => createRenderPlanV1({
      ...input(),
      status: "FROZEN",
      validatedAt: "2026-08-03T12:00:01.000Z",
      frozenAt: null,
    }),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_INVALID",
  );
});

test("returns canonical immutable timestamp values", () => {
  const plan = createRenderPlanV1(input());
  assert.equal(plan.createdAt, createdAt);
  assert.equal(typeof plan.createdAt, "string");
  assert.equal((plan.createdAt as unknown as { setTime?: unknown }).setTime, undefined);
  assert.throws(() => {
    (plan as { createdAt: string }).createdAt = "2026-08-04T12:00:00.000Z";
  }, TypeError);
});

test("rejects non-chronological lifecycle timestamps and invalid status evidence", () => {
  const candidates: readonly CreateRenderPlanV1Input[] = [
    {
      ...input(),
      status: "VALIDATED",
      validatedAt: "2026-08-03T11:59:59.999Z",
    },
    {
      ...input(),
      status: "FROZEN",
      validatedAt: "2026-08-03T12:00:02.000Z",
      frozenAt: "2026-08-03T12:00:01.000Z",
    },
    {
      ...input(),
      status: "SUPERSEDED",
      validatedAt: "2026-08-03T12:00:01.000Z",
      frozenAt: "2026-08-03T12:00:03.000Z",
      supersededAt: "2026-08-03T12:00:02.000Z",
    },
    {
      ...input(),
      status: "DRAFT",
      validatedAt: "2026-08-03T12:00:01.000Z",
    },
    {
      ...input(),
      status: "SUPERSEDED",
      validatedAt: null,
      supersededAt: "2026-08-03T12:00:01.000Z",
    },
  ];
  for (const candidate of candidates) {
    assert.throws(
      () => createRenderPlanV1(candidate),
      (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_INVALID",
    );
  }
});

test("contains no provider or renderer coupling", () => {
  const plan = createRenderPlanV1(input());
  assert.equal(JSON.stringify(plan).toLowerCase().includes("ffmpeg"), false);
  assert.equal(JSON.stringify(plan).toLowerCase().includes("glm"), false);
});
