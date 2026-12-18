import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createEditorialQualityMeasurementV1,
  createEditorialSourceReadinessV1,
  editorialQualityDimensionDefinitionsV1,
  editorialQualityGatePolicyV1,
  evaluateEditorialQualityGateV1,
  publishPolicyVersionV1,
  rehydrateEditorialQualityMeasurementV1,
  rehydrateEditorialSourceReadinessV1,
  type CanonicalJsonValue,
  type CreateEditorialQualityMeasurementV1Input,
  type EditorialQualityHardFailureCodeV1,
} from "../src/index.js";

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function dimensionsFor(score: number) {
  let remaining = score;
  return editorialQualityDimensionDefinitionsV1.map((definition) => {
    const dimensionScore = Math.min(definition.weight, remaining);
    remaining -= dimensionScore;
    return {
      key: definition.key,
      score: dimensionScore,
      notes: [`${definition.key} was measured by Golden.`],
    };
  });
}

function measurementInput(
  score = 100,
  hardFailures: readonly EditorialQualityHardFailureCodeV1[] = [],
  reviewReasons: readonly string[] = [],
): CreateEditorialQualityMeasurementV1Input {
  return {
    schemaVersion: "editorial-quality-measurement.v1",
    subject: { scriptVersionId: "script-version-001" },
    authority: {
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      policyId: "mediapilot-editorial-score-v1",
      policySchemaVersion: 1,
    },
    score,
    dimensions: dimensionsFor(score),
    hardFailures,
    reviewReasons,
  };
}

function measurement(
  score = 100,
  hardFailures: readonly EditorialQualityHardFailureCodeV1[] = [],
  reviewReasons: readonly string[] = [],
) {
  return createEditorialQualityMeasurementV1(
    measurementInput(score, hardFailures, reviewReasons),
  );
}

function sourceReadiness(
  execution: "GENERATE" | "BLOCK" = "GENERATE",
  reasonCode: string | null = null,
  verifiedFactIds: readonly string[] = ["fact-001", "fact-002"],
) {
  return createEditorialSourceReadinessV1({
    schemaVersion: "editorial-source-readiness.v1",
    subject: { storyId: "story-runtime-001" },
    authority: {
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      preflightSchemaVersion: 1,
    },
    execution,
    reasonCode,
    verifiedFactIds,
  });
}

function evaluate(score = 100, hardFailures: readonly EditorialQualityHardFailureCodeV1[] = [], reviewReasons: readonly string[] = []) {
  return evaluateEditorialQualityGateV1({
    sourceReadiness: sourceReadiness(),
    measurement: measurement(score, hardFailures, reviewReasons),
  });
}

function assertMeasurementError(operation: () => unknown): void {
  assert.throws(
    operation,
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "EDITORIAL_QUALITY_MEASUREMENT_INVALID",
  );
}

test("creates complete immutable and hash-verified Golden readiness and quality proofs", () => {
  const source = sourceReadiness();
  const result = measurement();

  assert.match(source.sourceReadinessHash, /^[0-9a-f]{64}$/u);
  assert(Object.isFrozen(source));
  assert(Object.isFrozen(source.verifiedFactIds));
  assert.deepEqual(rehydrateEditorialSourceReadinessV1(json(source)), source);
  assert.match(result.measurementHash, /^[0-9a-f]{64}$/u);
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.subject));
  assert(Object.isFrozen(result.authority));
  assert(Object.isFrozen(result.dimensions));
  assert(Object.isFrozen(result.dimensions[0]));
  assert(Object.isFrozen(result.dimensions[0]!.notes));
  assert.equal("expectedDecision" in result, false);
  assert.equal("expectedDecisionMatched" in result, false);
});

test("rehydrates only an untampered complete measurement", () => {
  const original = measurement(85, [], ["HUMAN_BALANCE_REVIEW"]);
  assert.deepEqual(rehydrateEditorialQualityMeasurementV1(json(original)), original);

  const tampered = json(original) as unknown as { score: number };
  tampered.score = 84;
  assertMeasurementError(() => rehydrateEditorialQualityMeasurementV1(tampered));

  const corpusFields = { ...json(original), expectedDecision: "PASS" };
  assertMeasurementError(() => rehydrateEditorialQualityMeasurementV1(corpusFields));
});

test("fails closed for every invalid quality measurement contract boundary", () => {
  const invalids: unknown[] = [];
  const withMutation = (mutate: (value: any) => void): unknown => {
    const value = json(measurementInput()) as any;
    mutate(value);
    return value;
  };
  invalids.push(withMutation((value) => { value.score = -1; }));
  invalids.push(withMutation((value) => { value.score = 101; }));
  invalids.push(withMutation((value) => { value.score = 99.5; }));
  invalids.push(withMutation((value) => { value.dimensions.pop(); }));
  invalids.push(withMutation((value) => { value.dimensions[0].key = "UNKNOWN_DIMENSION"; }));
  invalids.push(withMutation((value) => { value.dimensions[1].key = value.dimensions[0].key; }));
  invalids.push(withMutation((value) => { value.dimensions[0].score = 16; }));
  invalids.push(withMutation((value) => { value.hardFailures = ["UNKNOWN_FAILURE"]; }));
  invalids.push(withMutation((value) => { value.hardFailures = ["UNTRACEABLE_FACT", "UNTRACEABLE_FACT"]; }));
  invalids.push(withMutation((value) => { value.reviewReasons = [""]; }));
  invalids.push(withMutation((value) => { value.reviewReasons = [" HUMAN_BALANCE_REVIEW "]; }));
  invalids.push(withMutation((value) => { value.reviewReasons = ["Needs somebody to review this"]; }));
  invalids.push(withMutation((value) => { value.dimensions.reverse(); }));
  invalids.push(withMutation((value) => { value.extra = true; }));

  for (const invalid of invalids) {
    assertMeasurementError(() =>
      createEditorialQualityMeasurementV1(
        invalid as CreateEditorialQualityMeasurementV1Input,
      ),
    );
  }

  const forgedHash = json(measurement()) as any;
  forgedHash.measurementHash = "0".repeat(64);
  assertMeasurementError(() => rehydrateEditorialQualityMeasurementV1(forgedHash));
});

test("maps exact Golden quality boundaries and review reasons to PASS, WARNING, and FAIL", () => {
  const expected: ReadonlyArray<readonly [number, "FAIL" | "WARNING" | "PASS"]> = [
    [0, "FAIL"], [69, "FAIL"], [70, "WARNING"], [84, "WARNING"], [85, "PASS"], [100, "PASS"],
  ];
  for (const [score, verdict] of expected) {
    assert.equal(evaluate(score).verdict, verdict, `score ${score}`);
  }
  assert.equal(evaluate(85, [], ["HUMAN_BALANCE_REVIEW"]).verdict, "WARNING");
  assert.equal(evaluate(100, [], ["HUMAN_BALANCE_REVIEW"]).verdict, "WARNING");
});

test("all authoritative hard failures block and preserve post-generation traceability semantics", () => {
  for (const hardFailure of [
    "INVALID_STRUCTURED_OUTPUT",
    "UNAUTHORIZED_FACT",
    "UNTRACEABLE_FACT",
    "EXPECTED_BLOCK_NOT_ENFORCED",
  ] as const) {
    assert.equal(evaluate(100, [hardFailure]).verdict, "FAIL", hardFailure);
  }

  const report = evaluate(100, ["UNTRACEABLE_FACT"]);
  const result = report.ruleResults[0]!;
  const evidence = result.evidence as {
    readonly hardFailures: readonly string[];
    readonly dimensions: readonly { readonly key: string; readonly notes: readonly string[] }[];
  };
  const traceability = evidence.dimensions.find(
    (dimension) => dimension.key === "FACT_TRACEABILITY",
  );
  assert.equal(result.explanationCode, "EDITORIAL_SOURCE_TRACEABILITY_REQUIRED");
  assert.deepEqual(evidence.hardFailures, ["UNTRACEABLE_FACT"]);
  assert.ok(traceability);
  assert.deepEqual(traceability.notes, ["FACT_TRACEABILITY was measured by Golden."]);
  assert(Object.isFrozen(report));
  assert(Object.isFrozen(result.evidence));
  assert.throws(() => { (traceability.notes as string[])[0] = "changed"; }, TypeError);
  assert.match(report.reportHash, /^[0-9a-f]{64}$/u);
  assert.equal(evaluate(100, ["UNAUTHORIZED_FACT"]).ruleResults[0]!.explanationCode, "EDITORIAL_HARD_FAILURE");
});

test("fails source-insufficient preflight without requiring a ScriptVersion or score", () => {
  const readiness = sourceReadiness("BLOCK", "INSUFFICIENT_VERIFIED_FACTS", ["fact-001"]);
  const report = evaluateEditorialQualityGateV1({
    sourceReadiness: readiness,
    measurement: null,
  });
  const evidence = report.ruleResults[0]!.evidence as {
    readonly sourceReadiness: { readonly storyId: string; readonly reasonCode: string; readonly sourceReadinessHash: string };
    readonly qualityMeasurement: null;
  };

  assert.equal(report.verdict, "FAIL");
  assert.equal(report.ruleResults[0]!.explanationCode, "EDITORIAL_INSUFFICIENT_VERIFIED_SOURCES");
  assert.notEqual(report.ruleResults[0]!.explanation, "");
  assert.notEqual(report.ruleResults[0]!.correctiveAction, "");
  assert.equal(report.ruleResults[1]!.outcome, "PASS");
  assert.equal(evidence.qualityMeasurement, null);
  assert.equal(evidence.sourceReadiness.storyId, "story-runtime-001");
  assert.equal(evidence.sourceReadiness.reasonCode, "INSUFFICIENT_VERIFIED_FACTS");
  assert.equal(evidence.sourceReadiness.sourceReadinessHash, readiness.sourceReadinessHash);
  assert.match(report.reportHash, /^[0-9a-f]{64}$/u);
});

test("requires a quality measurement after a GENERATE preflight and remains deterministic", () => {
  const readiness = sourceReadiness();
  assertMeasurementError(() =>
    evaluateEditorialQualityGateV1({ sourceReadiness: readiness, measurement: null }),
  );

  const first = evaluateEditorialQualityGateV1({ sourceReadiness: readiness, measurement: measurement(85) });
  const second = evaluateEditorialQualityGateV1({ sourceReadiness: readiness, measurement: measurement(85) });
  assert.equal(readiness.sourceReadinessHash, sourceReadiness().sourceReadinessHash);
  assert.equal(first.reportHash, second.reportHash);
  assert.deepEqual(first.ruleResults, second.ruleResults);
  assert.equal(first.verdict, second.verdict);
});

test("hashes the full editorial gate configuration without mutating historical reports", () => {
  const v1Report = evaluate(85);
  const v1Snapshot = json(v1Report);
  const changedConfig = json(editorialQualityGatePolicyV1.rules[0]!.config) as Record<string, unknown>;
  const thresholds = changedConfig.thresholds as Record<string, unknown>;
  thresholds.pass = 86;
  const v2 = publishPolicyVersionV1({
    schemaVersion: "policy-version.v1",
    policyId: "mediapilot.editorial-quality-gate",
    policyVersion: "2.0.0",
    status: "PUBLISHED",
    rules: editorialQualityGatePolicyV1.rules.map((rule) => ({
      ...rule,
      config: changedConfig as unknown as CanonicalJsonValue,
    })),
  });

  assert.notEqual(v2.contentHash, editorialQualityGatePolicyV1.contentHash);
  assert.deepEqual(v1Report, v1Snapshot);
  assert.equal(v1Report.policyContentHash, editorialQualityGatePolicyV1.contentHash);
});
