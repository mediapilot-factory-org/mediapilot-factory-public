import assert from "node:assert/strict";
import { test } from "node:test";

import {
  evaluateGoldenScore,
  loadGoldenManifestBundle,
  type EditorialScorePolicyV1,
  type GoldenDimensionScoreV1,
} from "../src/index.js";

function scores(
  policy: EditorialScorePolicyV1,
  total: number,
): readonly GoldenDimensionScoreV1[] {
  let remaining = total;

  return policy.dimensions.map((dimension) => {
    const score = Math.min(dimension.weight, remaining);
    remaining -= score;

    return {
      key: dimension.key,
      score,
      notes: ["Deterministic test score."],
    };
  });
}

test("returns PASS at the editorial threshold", async () => {
  const { policy } = await loadGoldenManifestBundle();

  const result = evaluateGoldenScore(policy, {
    caseId: "GC-001",
    expectedDecision: "PASS",
    dimensions: scores(policy, 85),
    hardFailures: [],
  });

  assert.equal(result.score, 85);
  assert.equal(result.decision, "PASS");
  assert.equal(result.expectedDecisionMatched, true);
});

test("returns REVIEW between both thresholds", async () => {
  const { policy } = await loadGoldenManifestBundle();

  const result = evaluateGoldenScore(policy, {
    caseId: "GC-004",
    expectedDecision: "REVIEW",
    dimensions: scores(policy, 75),
    hardFailures: [],
  });

  assert.equal(result.decision, "REVIEW");
});

test("a hard failure overrides a perfect score", async () => {
  const { policy } = await loadGoldenManifestBundle();

  const result = evaluateGoldenScore(policy, {
    caseId: "GC-005",
    expectedDecision: "FAIL",
    dimensions: scores(policy, 100),
    hardFailures: ["UNTRACEABLE_FACT"],
  });

  assert.equal(result.score, 100);
  assert.equal(result.decision, "FAIL");
});

test("rejects an incomplete score sheet", async () => {
  const { policy } = await loadGoldenManifestBundle();

  assert.throws(
    () =>
      evaluateGoldenScore(policy, {
        caseId: "GC-001",
        expectedDecision: "PASS",
        dimensions: scores(policy, 100).slice(1),
        hardFailures: [],
      }),
    /Every score policy dimension must be evaluated/,
  );
});