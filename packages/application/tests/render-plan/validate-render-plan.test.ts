import assert from "node:assert/strict";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateVarietyV1,
} from "@mediapilot/domain";
import {
  ValidateRenderPlan,
  ValidateRenderPlanError,
  type AssetUsageLedgerRepository,
  type RenderPlanFreezeRepository,
} from "../../src/index.js";

function freeze() {
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "application-validation-plan", workspaceId: "application-validation-workspace", channelProfileId: "application-validation-channel", productionRunId: "application-validation-run", versionNumber: 1, status: "VALIDATED", scriptVersionId: "application-validation-script", scriptContentHash: "a".repeat(64),
    audioMaster: { generationId: "application-validation-generation", artifactId: "application-validation-artifact", artifactSha256: "b".repeat(64), durationMs: 1000 },
    narrativeTiming: { timingId: "application-validation-timing", timingHash: "c".repeat(64), scriptVersionId: "application-validation-script", generationId: "application-validation-generation", artifactId: "application-validation-artifact", durationMs: 1000, units: [{ scriptUnitId: "application-validation-unit", position: 1, startMs: 0, endMs: 1000 }] },
    templateVersion: { templateVersionId: "application-validation-template", templateVersion: "1.0.0", contentHash: "d".repeat(64) }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "application-validation-scene", position: 1, startMs: 0, endMs: 1000, durationMs: 1000, narrativeUnitIds: ["application-validation-unit"], layoutId: null, assets: [] }], createdAt: "2026-08-04T10:00:00.000Z", validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "application-validation-scene", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  return createRenderPlanFreezeV1({ sourceRenderPlan, sceneSelections, varietyReport: evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] }), historicalRenderPlans: [], assets: [], storyId: "application-validation-story", frozenAt: "2026-08-04T10:00:02.000Z" });
}

test("loads the immutable snapshot and durable Ledger once before returning a PASS report", async () => {
  const evidence = freeze();
  let calls = 0;
  const freezes: RenderPlanFreezeRepository = { async freeze() { throw new Error("not used"); }, async findByRenderPlan() { calls += 1; return evidence; } };
  const ledger: Pick<AssetUsageLedgerRepository, "list"> = { async list(input) { calls += 1; assert.equal(input.renderPlanId, evidence.renderPlanId); return { items: [], nextCursor: null }; } };
  const report = await new ValidateRenderPlan(freezes, ledger).execute({ workspaceId: evidence.workspaceId, renderPlanId: evidence.renderPlanId });
  assert.equal(report.verdict, "PASS");
  assert.equal(calls, 2);
});

test("keeps a normal business FAIL as a report and gives freeze absence a stable error", async () => {
  const freezes: RenderPlanFreezeRepository = { async freeze() { throw new Error("not used"); }, async findByRenderPlan() { return null; } };
  const ledger: Pick<AssetUsageLedgerRepository, "list"> = { async list() { throw new Error("not used"); } };
  await assert.rejects(() => new ValidateRenderPlan(freezes, ledger).execute({ workspaceId: "workspace", renderPlanId: "plan" }), (error: unknown) => error instanceof ValidateRenderPlanError && error.code === "RENDER_PLAN_VALIDATION_FREEZE_NOT_FOUND");
});

test("returns a business FAIL report and reads every Usage Ledger page without mutation", async () => {
  const evidence = freeze();
  const before = structuredClone(evidence);
  const freezes: RenderPlanFreezeRepository = { async freeze() { throw new Error("not used"); }, async findByRenderPlan() { return evidence; } };
  let pages = 0;
  const ledger: Pick<AssetUsageLedgerRepository, "list"> = { async list(input) {
    pages += 1;
    assert.equal(input.limit, 100);
    return pages === 1
      ? { items: [{}] as never, nextCursor: { occurredAt: "2026-08-04T10:00:02.000Z", usageIdentity: "cursor" } }
      : { items: [], nextCursor: null };
  } };
  const first = await new ValidateRenderPlan(freezes, ledger).execute({ workspaceId: evidence.workspaceId, renderPlanId: evidence.renderPlanId });
  assert.equal(first.verdict, "FAIL");
  assert.equal(pages, 2);
  assert.deepEqual(evidence, before);
});

test("classifies freeze and Ledger repository failures as persistence unavailability", async () => {
  const evidence = freeze();
  const brokenFreezes: RenderPlanFreezeRepository = { async freeze() { throw new Error("not used"); }, async findByRenderPlan() { throw new Error("freeze database unavailable"); } };
  const healthyLedger: Pick<AssetUsageLedgerRepository, "list"> = { async list() { return { items: [], nextCursor: null }; } };
  await assert.rejects(() => new ValidateRenderPlan(brokenFreezes, healthyLedger).execute({ workspaceId: evidence.workspaceId, renderPlanId: evidence.renderPlanId }), (error: unknown) => error instanceof ValidateRenderPlanError && error.code === "RENDER_PLAN_VALIDATION_REPOSITORY_UNAVAILABLE");
  const healthyFreezes: RenderPlanFreezeRepository = { async freeze() { throw new Error("not used"); }, async findByRenderPlan() { return evidence; } };
  const brokenLedger: Pick<AssetUsageLedgerRepository, "list"> = { async list() { throw new Error("ledger database unavailable"); } };
  await assert.rejects(() => new ValidateRenderPlan(healthyFreezes, brokenLedger).execute({ workspaceId: evidence.workspaceId, renderPlanId: evidence.renderPlanId }), (error: unknown) => error instanceof ValidateRenderPlanError && error.code === "RENDER_PLAN_VALIDATION_REPOSITORY_UNAVAILABLE");
});
