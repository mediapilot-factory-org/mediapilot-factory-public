import assert from "node:assert/strict";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  createRenderPlanV1,
  DomainError,
  evaluateVarietyV1,
  publishVarietyPolicyV1,
  projectRenderVarietyRecoveryV1,
  rehydrateVarietyReportV1,
  type RenderPlanStatus,
  type SceneAssetSelectionV1,
  type VarietyPolicyV1,
} from "../src/index.js";

const basePolicy = approvedVarietyPolicyV1;
const workspaceId = "workspace-variety";
const channelProfileId = "channel-variety";

type AssetFixture = Readonly<{ sha256: string; parent?: Readonly<{ id: string; versionId: string; sha256: string }>; templateOnly?: boolean }>;

function sha256(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

function asset(seed: string, parent?: AssetFixture["parent"]): AssetFixture {
  return parent === undefined ? { sha256: sha256(seed) } : { sha256: sha256(seed), parent };
}

function templateOnly(): AssetFixture {
  return { sha256: sha256("f"), templateOnly: true };
}

function selection(sceneId: string, position: number, fixture: AssetFixture): SceneAssetSelectionV1 {
  if (fixture.templateOnly) {
    return { sceneId, outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null };
  }
  return {
    sceneId,
    outcome: "ASSET",
    reasonCode: null,
    asset: {
      assetId: `asset-${position}`,
      assetVersionId: `version-${position}-${fixture.sha256.slice(0, 4)}`,
      assetSha256: fixture.sha256,
      rightsDecisionId: `rights-${position}`,
      rightsDecisionHash: sha256(String((position % 9) + 1)),
      derivativeParent: fixture.parent === undefined ? null : {
        parentAssetId: fixture.parent.id,
        parentAssetVersionId: fixture.parent.versionId,
        parentAssetSha256: fixture.parent.sha256,
      },
    },
  };
}

function renderPlan(
  fixtures: readonly AssetFixture[],
  options: Partial<{
    renderPlanId: string;
    productionRunId: string;
    workspaceId: string;
    channelProfileId: string;
    status: RenderPlanStatus;
    frozenAt: string | null;
    policy: VarietyPolicyV1;
    varietyPolicyReference: Readonly<{
      policyVersion: string;
      policyHash: string;
      thresholds: VarietyPolicyV1["thresholds"];
    }>;
  }> = {},
) {
  const status = options.status ?? "DRAFT";
  const policy = options.policy ?? basePolicy;
  const selections = fixtures.map((item, index) => selection(`scene-v1-${String(index + 1).padStart(6, "0")}`, index + 1, item));
  const durationMs = fixtures.length * 1_000;
  const plan = createRenderPlanV1({
    renderPlanId: options.renderPlanId ?? "plan-current",
    workspaceId: options.workspaceId ?? workspaceId,
    channelProfileId: options.channelProfileId ?? channelProfileId,
    productionRunId: options.productionRunId ?? "run-current",
    versionNumber: 1,
    status,
    scriptVersionId: "script-variety",
    scriptContentHash: sha256("a"),
    audioMaster: { generationId: "generation-variety", artifactId: "artifact-variety", artifactSha256: sha256("b"), durationMs },
    narrativeTiming: {
      timingId: "timing-variety",
      timingHash: sha256("c"),
      scriptVersionId: "script-variety",
      generationId: "generation-variety",
      artifactId: "artifact-variety",
      durationMs,
      units: fixtures.map((_, index) => ({ scriptUnitId: `unit-${index + 1}`, position: index + 1, startMs: index * 1_000, endMs: (index + 1) * 1_000 })),
    },
    templateVersion: { templateVersionId: "template-variety", templateVersion: "1.0.0", contentHash: sha256("d") },
    varietyPolicy: options.varietyPolicyReference ?? { policyVersion: policy.policyVersion, policyHash: policy.contentHash, thresholds: policy.thresholds },
    scenes: selections.map((item, index) => ({
      sceneId: item.sceneId,
      position: index + 1,
      startMs: index * 1_000,
      endMs: (index + 1) * 1_000,
      durationMs: 1_000,
      narrativeUnitIds: [`unit-${index + 1}`],
      layoutId: null,
      assets: item.asset === null ? [] : [{
        usageSlot: "primary",
        assetVersionId: item.asset.assetVersionId,
        assetSha256: item.asset.assetSha256,
        rightsDecisionId: item.asset.rightsDecisionId,
        rightsDecisionHash: item.asset.rightsDecisionHash,
      }],
    })),
    createdAt: "2026-08-04T08:00:00.000Z",
    validatedAt: status === "DRAFT" ? null : "2026-08-04T08:00:01.000Z",
    frozenAt: status === "FROZEN" ? options.frozenAt ?? "2026-08-04T08:00:02.000Z" : null,
    supersededAt: null,
  });
  return { plan, selections };
}

function evaluate(fixtures: readonly AssetFixture[], history: readonly ReturnType<typeof renderPlan>[] = [], policy = basePolicy) {
  const current = renderPlan(fixtures, { policy });
  return evaluateVarietyV1({
    policy,
    renderPlan: current.plan,
    sceneSelections: current.selections,
    historicalRenderPlans: history.map((entry) => ({ renderPlan: entry.plan, sceneSelections: entry.selections })),
  });
}

function hasReason(report: ReturnType<typeof evaluateVarietyV1>, reasonCode: string): boolean {
  return report.findings.some((finding) => finding.reasonCode === reasonCode);
}

test("evaluates secondary storyboard images and keeps required illustrations during recovery", () => {
  const base = renderPlan([asset("a"), asset("b")], { status: "VALIDATED" });
  const { schemaVersion: _schema, contentHash: _hash, ...input } = base.plan;
  const source = input.scenes[0]!;
  const second = { ...input.scenes[1]!.assets[0]!, usageSlot: "shot-2" };
  const plan = createRenderPlanV1({ ...input, scenes: [
    { ...source, assets: [...source.assets, second], storyboard: {
      layout: "SUCCESSIVE_SHOTS",
      shots: ["primary", "shot-2"].map((usageSlot) => ({ usageSlot, durationMs: 500, cropNormalizedXYWH: [0, 0, 1, 1] as const, scaleLabel: null, attribution: "Institutional test source" })),
      manufactureDisclaimer: null,
    } },
    input.scenes[1]!,
  ] });
  const report = evaluateVarietyV1({ policy: basePolicy, renderPlan: plan, sceneSelections: base.selections, historicalRenderPlans: [] });
  assert.equal(report.evaluatedScenes.length, 3);
  assert.equal(report.evaluatedScenes[1]!.assetSha256, second.assetSha256);
  assert(report.findings.some((finding) => finding.reasonCode === "EXACT_VISUAL_NEARBY" && finding.relatedSceneId === source.sceneId + "~shot-2"));
  assert.deepEqual(rehydrateVarietyReportV1(report), report);
  assert.throws(() => projectRenderVarietyRecoveryV1({ sourceRenderPlan: plan, sceneSelections: base.selections, historicalRenderPlans: [] }), DomainError);
});

test("publishes an immutable deterministic VarietyPolicy and hashes threshold changes", () => {
  const { contentHash: _contentHash, ...policyInput } = basePolicy;
  const first = publishVarietyPolicyV1(policyInput);
  const changed = publishVarietyPolicyV1({
    schemaVersion: "variety-policy.v1",
    policyVersion: "1.0.0",
    thresholds: { ...basePolicy.thresholds, exactVisualPlanMaximumUses: 1 },
  });
  assert.equal(first.contentHash, basePolicy.contentHash);
  assert.notEqual(changed.contentHash, first.contentHash);
  assert.ok(Object.isFrozen(first));
  assert.throws(
    () => publishVarietyPolicyV1({ schemaVersion: "variety-policy.v1", policyVersion: "1.0.0", thresholds: { ...basePolicy.thresholds, historicalPlanLimit: 11 } }),
    (error: unknown) => error instanceof DomainError && error.code === "VARIETY_POLICY_INVALID",
  );
});

test("rejects duplicate historical RenderPlan ids before history filtering, sorting, or counting", () => {
  const shared = renderPlan([asset("a")], { renderPlanId: "history-shared", productionRunId: "run-shared", status: "FROZEN", frozenAt: "2026-08-04T08:00:03.000Z" });
  const divergent = renderPlan([asset("b")], { renderPlanId: "history-shared", productionRunId: "run-divergent", status: "FROZEN", frozenAt: "2026-08-04T08:00:04.000Z" });
  const current = renderPlan([asset("a")]);
  const evaluateHistory = (historicalRenderPlans: readonly typeof shared[]) => evaluateVarietyV1({
    policy: basePolicy,
    renderPlan: current.plan,
    sceneSelections: current.selections,
    historicalRenderPlans: historicalRenderPlans.map((entry) => ({ renderPlan: entry.plan, sceneSelections: entry.selections })),
  });
  for (const history of [[shared, shared, shared], [shared, divergent] as typeof shared[]]) {
    assert.throws(
      () => evaluateHistory(history),
      (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID" && error.message === "historicalRenderPlans must contain unique renderPlanId values.",
    );
    assert.throws(
      () => evaluateHistory([...history].reverse()),
      (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID" && error.message === "historicalRenderPlans must contain unique renderPlanId values.",
    );
  }
});

test("uses a locale-independent RenderPlanId tie-breaker and stable report hash", () => {
  const sameFrozenAt = "2026-08-04T08:00:03.000Z";
  const histories = ["history-z", "history-A", "history-1"].map((renderPlanId) => renderPlan([asset("b")], {
    renderPlanId,
    productionRunId: `run-${renderPlanId}`,
    status: "FROZEN",
    frozenAt: sameFrozenAt,
  }));
  const first = evaluate([asset("a")], histories);
  const second = evaluate([asset("a")], [...histories].reverse());
  assert.deepEqual(first, second);
  assert.equal(first.contentHash, second.contentHash);
  assert.deepEqual(first.historicalCorpus.map((item) => item.renderPlanId), ["history-1", "history-A", "history-z"]);
});

test("rejects every divergent RenderPlan VarietyPolicy reference", () => {
  const current = renderPlan([asset("a")]);
  const divergentReferences = [
    { ...current.plan.varietyPolicy, policyVersion: "1.0.1" },
    { ...current.plan.varietyPolicy, policyHash: sha256("0") },
    { ...current.plan.varietyPolicy, thresholds: { ...current.plan.varietyPolicy.thresholds, exactVisualPlanMaximumUses: 1 } },
  ];
  for (const varietyPolicyReference of divergentReferences) {
    const divergent = renderPlan([asset("a")], { varietyPolicyReference });
    assert.throws(
      () => evaluateVarietyV1({ policy: basePolicy, renderPlan: divergent.plan, sceneSelections: divergent.selections, historicalRenderPlans: [] }),
      (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID",
    );
  }
});

test("blocks exact visuals only below the approved nearby distance", () => {
  assert.equal(hasReason(evaluate([asset("a"), asset("a")]), "EXACT_VISUAL_NEARBY"), true);
  const distant = evaluate([asset("a"), asset("b"), asset("c"), asset("d"), asset("e"), asset("f"), asset("1"), asset("2"), asset("a")]);
  assert.equal(hasReason(distant, "EXACT_VISUAL_NEARBY"), false);
});

test("blocks visual families only below the approved nearby distance and keeps originals distinct", () => {
  const parent = { id: "parent", versionId: "parent-version", sha256: sha256("e") };
  assert.equal(hasReason(evaluate([asset("a", parent), asset("b", parent)]), "VISUAL_FAMILY_NEARBY"), true);
  const distant = evaluate([asset("a", parent), asset("c"), asset("d"), asset("1"), asset("b", parent)]);
  assert.equal(hasReason(distant, "VISUAL_FAMILY_NEARBY"), false);
  assert.equal(hasReason(evaluate([asset("a"), asset("b")]), "VISUAL_FAMILY_NEARBY"), false);
});

test("enforces exact and visual-family plan limits at the precise boundaries", () => {
  const spacedExact = [asset("a"), asset("b"), asset("c"), asset("d"), asset("e"), asset("f"), asset("1"), asset("2"), asset("a")];
  assert.equal(hasReason(evaluate(spacedExact), "EXACT_VISUAL_PLAN_LIMIT"), false);
  assert.equal(hasReason(evaluate([...spacedExact, asset("a")]), "EXACT_VISUAL_PLAN_LIMIT"), true);
  const parent = { id: "parent", versionId: "parent-version", sha256: sha256("e") };
  const threeFamily = [asset("a", parent), asset("b", parent), asset("c", parent)];
  assert.equal(hasReason(evaluate(threeFamily), "VISUAL_FAMILY_PLAN_LIMIT"), false);
  assert.equal(hasReason(evaluate([...threeFamily, asset("d", parent)]), "VISUAL_FAMILY_PLAN_LIMIT"), true);
});

test("records TEMPLATE_ONLY as NOT_APPLICABLE without inventing an identity", () => {
  const report = evaluate([templateOnly()]);
  assert.equal(report.applicability, "NOT_APPLICABLE");
  assert.equal(report.decision, "PASS");
  assert.deepEqual(report.findings, [{
    severity: "NOT_APPLICABLE",
    reasonCode: "TEMPLATE_ONLY_NOT_APPLICABLE",
    sceneId: "scene-v1-000001",
    scenePosition: 1,
    relatedSceneId: null,
    relatedScenePosition: null,
    distanceScenes: null,
    occurrenceCount: null,
    assetSha256: null,
    visualFamilySha256: null,
    derivativeParent: null,
    historicalRenderPlanIds: [],
  }]);
  assert.deepEqual(report.evaluatedScenes, [{
    sceneId: "scene-v1-000001",
    scenePosition: 1,
    outcome: "TEMPLATE_ONLY",
    assetSha256: null,
    visualFamilySha256: null,
    derivativeParent: null,
  }]);
});

test("rehydration rejects reason-code proof fields that disagree with evaluated evidence", () => {
  const parent = { id: "parent", versionId: "parent-version", sha256: sha256("e") };
  const previous = renderPlan([asset("a")], { renderPlanId: "history-previous", productionRunId: "run-previous", status: "FROZEN", frozenAt: "2026-08-04T08:00:04.000Z" });
  const histories = [1, 2, 3].map((index) => renderPlan([asset(String(index), parent)], { renderPlanId: `history-${index}`, productionRunId: `run-${index}`, status: "FROZEN", frozenAt: `2026-08-04T08:00:0${index}.000Z` }));
  const reports = [
    evaluate([templateOnly()]),
    evaluate([asset("a"), asset("a")]),
    evaluate([asset("a", parent), asset("b", parent)]),
    evaluate([asset("a"), asset("b"), asset("c"), asset("d"), asset("e"), asset("f"), asset("1"), asset("2"), asset("a"), asset("a")]),
    evaluate([asset("a", parent), asset("b", parent), asset("c", parent), asset("d", parent)]),
    evaluate([asset("a")], [previous]),
    evaluate([asset("a", parent)], histories),
  ];
  const corruptions: readonly ((finding: Record<string, unknown>) => void)[] = [
    (finding) => { finding.severity = "BLOCK"; },
    (finding) => { finding.distanceScenes = 99; },
    (finding) => { finding.visualFamilySha256 = sha256("0"); },
    (finding) => { finding.occurrenceCount = 1; },
    (finding) => { finding.assetSha256 = sha256("0"); },
    (finding) => { finding.historicalRenderPlanIds = []; },
    (finding) => { finding.occurrenceCount = 1; },
  ];

  for (let index = 0; index < reports.length; index += 1) {
    const report = structuredClone(reports[index]!);
    const finding = report.findings[0] as unknown as Record<string, unknown>;
    corruptions[index]!(finding);
    assert.throws(
      () => rehydrateVarietyReportV1(report),
      (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID",
    );
  }
});

test("uses only the immediately previous comparable plan for exact-visual history", () => {
  const previous = renderPlan([asset("a")], { renderPlanId: "history-previous", productionRunId: "run-previous", status: "FROZEN", frozenAt: "2026-08-04T08:00:04.000Z" });
  const older = renderPlan([asset("b")], { renderPlanId: "history-older", productionRunId: "run-older", status: "FROZEN", frozenAt: "2026-08-04T08:00:03.000Z" });
  const report = evaluate([asset("a")], [older, previous]);
  assert.equal(hasReason(report, "EXACT_VISUAL_PREVIOUS_PLAN"), true);
  assert.deepEqual(report.historicalCorpus.map((item) => item.renderPlanId), ["history-previous", "history-older"]);
});

test("applies the visual-family history penalty at three comparable plans but not two", () => {
  const parent = { id: "parent", versionId: "parent-version", sha256: sha256("e") };
  const histories = [1, 2, 3].map((index) => renderPlan([asset(String(index), parent)], { renderPlanId: `history-${index}`, productionRunId: `run-${index}`, status: "FROZEN", frozenAt: `2026-08-04T08:00:0${index}.000Z` }));
  assert.equal(hasReason(evaluate([asset("a", parent)], histories), "VISUAL_FAMILY_HISTORY_FREQUENCY"), true);
  assert.equal(hasReason(evaluate([asset("a", parent)], histories.slice(0, 2)), "VISUAL_FAMILY_HISTORY_FREQUENCY"), false);
});

test("bounds, filters, and canonically orders comparable history", () => {
  const comparable = Array.from({ length: 11 }, (_, index) => renderPlan([asset("a")], {
    renderPlanId: `history-${String(index).padStart(2, "0")}`,
    productionRunId: `run-${index}`,
    status: "FROZEN",
    frozenAt: `2026-08-04T08:${String(index).padStart(2, "0")}:02.000Z`,
  }));
  const foreignWorkspace = renderPlan([asset("a")], { renderPlanId: "foreign-workspace", productionRunId: "foreign-run", workspaceId: "other-workspace", status: "FROZEN", frozenAt: "2026-08-04T09:00:00.000Z" });
  const foreignChannel = renderPlan([asset("a")], { renderPlanId: "foreign-channel", productionRunId: "foreign-channel-run", channelProfileId: "other-channel", status: "FROZEN", frozenAt: "2026-08-04T09:00:00.000Z" });
  const currentProduction = renderPlan([asset("a")], { renderPlanId: "different-plan-same-run", productionRunId: "run-current", status: "FROZEN", frozenAt: "2026-08-04T09:00:00.000Z" });
  const first = evaluate([asset("a")], [...comparable, foreignWorkspace, foreignChannel, currentProduction]);
  const second = evaluate([asset("a")], [currentProduction, foreignChannel, ...[...comparable].reverse(), foreignWorkspace]);
  assert.equal(first.historicalCorpus.length, 10);
  assert.deepEqual(first, second);
  assert.equal(first.historicalCorpus[0]?.renderPlanId, "history-10");
});

test("normalizes selections and reports independently of input order without mutating inputs", () => {
  const current = renderPlan([asset("a"), templateOnly(), asset("b")]);
  const input = {
    policy: basePolicy,
    renderPlan: current.plan,
    sceneSelections: [...current.selections].reverse(),
    historicalRenderPlans: [],
  };
  const before = structuredClone(input);
  const first = evaluateVarietyV1(input);
  const second = evaluateVarietyV1({ ...input, sceneSelections: current.selections });
  assert.deepEqual(first, second);
  assert.equal(first.contentHash, second.contentHash);
  assert.deepEqual(input, before);
  assert.equal(first.policy.policyHash, basePolicy.contentHash);
  assert.equal(first.policy.thresholds.exactVisualNearbySceneDistance, 8);
});

test("preserves complete derivative parentage and rejects divergent RenderPlan references", () => {
  const parent = { id: "parent-id", versionId: "parent-version-id", sha256: sha256("e") };
  const current = renderPlan([asset("a", parent)]);
  const report = evaluateVarietyV1({ policy: basePolicy, renderPlan: current.plan, sceneSelections: current.selections, historicalRenderPlans: [] });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.evaluatedScenes[0]?.derivativeParent, {
    parentAssetId: "parent-id",
    parentAssetVersionId: "parent-version-id",
    parentAssetSha256: sha256("e"),
  });
  assert.throws(
    () => evaluateVarietyV1({
      policy: basePolicy,
      renderPlan: current.plan,
      sceneSelections: [{ ...current.selections[0]!, asset: { ...current.selections[0]!.asset!, rightsDecisionHash: sha256("0") } }],
      historicalRenderPlans: [],
    }),
    (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID",
  );
});

test("aggregates PASS, PENALTY, and BLOCK without changing RightsDecision references", () => {
  assert.equal(evaluate([asset("a")]).decision, "PASS");
  const previous = renderPlan([asset("a")], { renderPlanId: "history-penalty", productionRunId: "run-penalty", status: "FROZEN", frozenAt: "2026-08-04T08:00:03.000Z" });
  assert.equal(evaluate([asset("a")], [previous]).decision, "PENALTY");
  assert.equal(evaluate([asset("a"), asset("a")]).decision, "BLOCK");
});
