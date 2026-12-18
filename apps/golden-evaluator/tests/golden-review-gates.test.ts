import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyGoldenReviewGates,
  deriveGoldenReviewReasons,
  evaluateGoldenScore,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
} from "../src/index.js";

test("forces REVIEW for a controversial topic", async () => {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);

  const corpusCase = manifests.corpus.cases.find(
    (item) => item.id === "GC-004",
  );

  const fixture = fixtures.cases.find(
    (item) => item.caseId === "GC-004",
  );

  assert.ok(corpusCase);
  assert.ok(fixture);

  const baseScore = evaluateGoldenScore(
    manifests.policy,
    {
      caseId: corpusCase.id,
      expectedDecision: corpusCase.expectedDecision,
      dimensions: manifests.policy.dimensions.map(
        (dimension) => ({
          key: dimension.key,
          score: dimension.weight,
          notes: ["Perfect deterministic score."],
        }),
      ),
      hardFailures: [],
    },
  );

  const result = applyGoldenReviewGates(
    baseScore,
    deriveGoldenReviewReasons(
      corpusCase,
      fixture,
    ),
  );

  assert.equal(baseScore.decision, "PASS");
  assert.equal(result.decision, "REVIEW");
  assert.equal(result.expectedDecisionMatched, true);

  assert.deepEqual(
    result.reviewReasons,
    ["HUMAN_BALANCE_REVIEW"],
  );
});

test("keeps factual failure stronger than review", () => {
  const result = applyGoldenReviewGates(
    {
      caseId: "GC-007",
      score: 100,
      maximumScore: 100,
      decision: "FAIL",
      expectedDecision: "REVIEW",
      expectedDecisionMatched: false,
      dimensions: [],
      hardFailures: ["UNTRACEABLE_FACT"],
    },
    ["FRESHNESS_REVIEW_REQUIRED"],
  );

  assert.equal(result.decision, "FAIL");
  assert.equal(result.expectedDecisionMatched, false);

  assert.deepEqual(
    result.reviewReasons,
    ["FRESHNESS_REVIEW_REQUIRED"],
  );
});
