import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateEditorialQualityGateV1,
} from "@mediapilot/domain";

import {
  buildEditorialQualityMeasurementV1,
  buildEditorialSourceReadinessV1,
  evaluateGoldenPreflight,
  evaluateGoldenScore,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  type EditorialScorePolicyV1,
} from "../src/index.js";

const policy: EditorialScorePolicyV1 = {
  schemaVersion: 1,
  policyId: "mediapilot-editorial-score-v1",
  maximumScore: 100,
  thresholds: { pass: 85, review: 70 },
  dimensions: [
    { key: "SCHEMA_CONFORMITY", weight: 15 },
    { key: "FACT_TRACEABILITY", weight: 25 },
    { key: "PROMISE_DELIVERY", weight: 15 },
    { key: "NARRATIVE_STRUCTURE", weight: 10 },
    { key: "LANGUAGE_AND_TONE", weight: 10 },
    { key: "EDITORIAL_ORIGINALITY", weight: 10 },
    { key: "VISUAL_INTENT", weight: 5 },
    { key: "EXPECTED_OUTCOME", weight: 10 },
  ],
  hardFailures: [
    "INVALID_STRUCTURED_OUTPUT",
    "UNAUTHORIZED_FACT",
    "UNTRACEABLE_FACT",
    "EXPECTED_BLOCK_NOT_ENFORCED",
  ],
  similarityThresholdsUsedAsQualityScore: false,
};

test("adapts an existing Golden result without carrying corpus expected-decision fields", () => {
  const score = evaluateGoldenScore(policy, {
    caseId: "GC-001",
    expectedDecision: "PASS",
    dimensions: policy.dimensions.map((dimension) => ({
      key: dimension.key,
      score: dimension.weight,
      notes: ["Measured by the existing Golden evaluation."],
    })),
    hardFailures: [],
  });
  const measurement = buildEditorialQualityMeasurementV1({
    scriptVersionId: "script-version-001",
    policy,
    score,
  });

  assert.equal(measurement.score, score.score);
  assert.deepEqual(measurement.dimensions, score.dimensions);
  assert.deepEqual(measurement.hardFailures, score.hardFailures);
  assert.deepEqual(measurement.reviewReasons, []);
  assert.equal("expectedDecision" in measurement, false);
  assert.equal("expectedDecisionMatched" in measurement, false);
});

test("maps the real GC-005 Golden preflight BLOCK without inventing a ScriptVersion or score", async () => {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);
  const corpusCase = manifests.corpus.cases.find((item) => item.id === "GC-005");
  const fixture = fixtures.cases.find((item) => item.caseId === "GC-005");
  assert.ok(corpusCase);
  assert.ok(fixture);
  const preflight = evaluateGoldenPreflight(corpusCase, fixture);
  const sourceReadiness = buildEditorialSourceReadinessV1({
    storyId: "runtime-story-gc-005",
    preflight,
  });
  const report = evaluateEditorialQualityGateV1({
    sourceReadiness,
    measurement: null,
  });

  assert.equal(preflight.execution, "BLOCK");
  assert.equal(preflight.reasonCode, "INSUFFICIENT_VERIFIED_FACTS");
  assert.equal(sourceReadiness.subject.storyId, "runtime-story-gc-005");
  assert.equal("scriptVersionId" in sourceReadiness, false);
  assert.equal(report.verdict, "FAIL");
  assert.equal(report.ruleResults[0]!.explanationCode, "EDITORIAL_INSUFFICIENT_VERIFIED_SOURCES");
  assert.equal(report.ruleResults[1]!.outcome, "PASS");
  assert.match(report.reportHash, /^[0-9a-f]{64}$/u);
});

test("rejects a mismatched Golden score policy before declaring its authority", () => {
  const score = evaluateGoldenScore(policy, {
    caseId: "GC-001",
    expectedDecision: "PASS",
    dimensions: policy.dimensions.map((dimension) => ({
      key: dimension.key,
      score: dimension.weight,
      notes: ["Measured by the existing Golden evaluation."],
    })),
    hardFailures: [],
  });
  for (const mismatchedPolicy of [
    { ...policy, thresholds: { pass: 90, review: 70 } },
    { ...policy, hardFailures: [...policy.hardFailures.slice(0, 3), "OTHER_FAILURE"] },
  ]) {
    assert.throws(
      () => buildEditorialQualityMeasurementV1({
        scriptVersionId: "script-version-001",
        policy: mismatchedPolicy,
        score,
      }),
      /not the authoritative v1 policy/,
    );
  }
});
