import assert from "node:assert/strict";
import test from "node:test";

import {
  FreezeRenderPlan,
  type RenderPlanFreezePersistResult,
  type RenderPlanFreezeRepository,
} from "../../src/index.js";
import {
  approvedVarietyPolicyV1,
  createRenderPlanV1,
  evaluateVarietyV1,
  type RenderPlanFreezeV1,
} from "@mediapilot/domain";

function input() {
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "application-freeze-plan", workspaceId: "application-workspace", channelProfileId: "application-channel", productionRunId: "application-run", versionNumber: 1,
    status: "VALIDATED", scriptVersionId: "application-script", scriptContentHash: "a".repeat(64),
    audioMaster: { generationId: "application-generation", artifactId: "application-artifact", artifactSha256: "b".repeat(64), durationMs: 1_000 },
    narrativeTiming: { timingId: "application-timing", timingHash: "c".repeat(64), scriptVersionId: "application-script", generationId: "application-generation", artifactId: "application-artifact", durationMs: 1_000, units: [{ scriptUnitId: "application-unit", position: 1, startMs: 0, endMs: 1_000 }] },
    templateVersion: { templateVersionId: "application-template", templateVersion: "1.0.0", contentHash: "d".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "application-scene", position: 1, startMs: 0, endMs: 1_000, durationMs: 1_000, narrativeUnitIds: ["application-unit"], layoutId: null, assets: [] }],
    createdAt: "2026-08-04T10:00:00.000Z", validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "application-scene", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  return {
    sourceRenderPlan,
    varietyReport: evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] }),
    sceneSelections,
    historicalRenderPlans: [],
    assets: [], storyId: "application-story", frozenAt: "2026-08-04T10:00:02.000Z",
  };
}

test("orchestrates only the Domain freeze snapshot and its persistence port", async () => {
  let persisted: RenderPlanFreezeV1 | null = null;
  const repository: RenderPlanFreezeRepository = {
    async freeze(freeze): Promise<RenderPlanFreezePersistResult> {
      persisted = freeze;
      return { outcome: "FROZEN", freeze };
    },
    async findByRenderPlan() { return null; },
  };
  const result = await new FreezeRenderPlan(repository).execute(input());
  assert.equal(result.outcome, "FROZEN");
  assert.equal(result.freeze.frozenRenderPlan.status, "FROZEN");
  assert.equal(result.freeze.expectedUsageLedgerEntries.length, 0);
});

test("propagates a reconciled replay without mutating the caller input", async () => {
  const candidate = input();
  const before = structuredClone(candidate);
  const repository: RenderPlanFreezeRepository = {
    async freeze(freeze) { return { outcome: "REPLAYED", freeze }; },
    async findByRenderPlan() { return null; },
  };
  const result = await new FreezeRenderPlan(repository).execute(candidate);
  assert.equal(result.outcome, "REPLAYED");
  assert.deepEqual(candidate, before);
});

test("propagates reconciliation errors from persistence unchanged", async () => {
  const expected = new Error("reconciliation required");
  const repository: RenderPlanFreezeRepository = {
    async freeze() { throw expected; },
    async findByRenderPlan() { return null; },
  };
  await assert.rejects(new FreezeRenderPlan(repository).execute(input()), (error: unknown) => error === expected);
});
