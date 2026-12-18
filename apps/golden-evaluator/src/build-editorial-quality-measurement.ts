import {
  createEditorialQualityMeasurementV1,
  type EditorialQualityMeasurementV1,
} from "@mediapilot/domain";

import type {
  GoldenQualityMeasurementResultV1,
} from "./evaluate-golden-score.js";
import type {
  EditorialScorePolicyV1,
} from "./golden-manifests.js";

export interface BuildEditorialQualityMeasurementV1Input {
  readonly scriptVersionId: string;
  readonly policy: EditorialScorePolicyV1;
  readonly score: GoldenQualityMeasurementResultV1;
}

const authoritativeDimensions = [
  ["SCHEMA_CONFORMITY", 15],
  ["FACT_TRACEABILITY", 25],
  ["PROMISE_DELIVERY", 15],
  ["NARRATIVE_STRUCTURE", 10],
  ["LANGUAGE_AND_TONE", 10],
  ["EDITORIAL_ORIGINALITY", 10],
  ["VISUAL_INTENT", 5],
  ["EXPECTED_OUTCOME", 10],
] as const;

const authoritativeHardFailures = [
  "INVALID_STRUCTURED_OUTPUT",
  "UNAUTHORIZED_FACT",
  "UNTRACEABLE_FACT",
  "EXPECTED_BLOCK_NOT_ENFORCED",
] as const;

function assertAuthoritativeEditorialScorePolicyV1(
  policy: EditorialScorePolicyV1,
): void {
  if (
    policy.schemaVersion !== 1 ||
    policy.policyId !== "mediapilot-editorial-score-v1" ||
    policy.maximumScore !== 100 ||
    policy.thresholds.pass !== 85 ||
    policy.thresholds.review !== 70 ||
    policy.similarityThresholdsUsedAsQualityScore !== false ||
    policy.dimensions.length !== authoritativeDimensions.length ||
    policy.dimensions.some((dimension, index) =>
      dimension.key !== authoritativeDimensions[index]?.[0] ||
      dimension.weight !== authoritativeDimensions[index]?.[1]
    ) ||
    policy.hardFailures.length !== authoritativeHardFailures.length ||
    policy.hardFailures.some((failure, index) => failure !== authoritativeHardFailures[index])
  ) {
    throw new Error("The Golden editorial score policy is not the authoritative v1 policy.");
  }
}

/**
 * Converts an already computed Golden result to the immutable Domain boundary.
 * It deliberately consumes the existing result and never invokes score calculation.
 */
export function buildEditorialQualityMeasurementV1(
  input: BuildEditorialQualityMeasurementV1Input,
): EditorialQualityMeasurementV1 {
  assertAuthoritativeEditorialScorePolicyV1(input.policy);
  return createEditorialQualityMeasurementV1({
    schemaVersion: "editorial-quality-measurement.v1",
    subject: { scriptVersionId: input.scriptVersionId },
    authority: {
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      policyId: "mediapilot-editorial-score-v1",
      policySchemaVersion: input.policy.schemaVersion,
    },
    score: input.score.score,
    dimensions: input.score.dimensions.map((dimension) => ({
      key: dimension.key as EditorialQualityMeasurementV1["dimensions"][number]["key"],
      score: dimension.score,
      notes: dimension.notes,
    })),
    hardFailures: input.score.hardFailures as EditorialQualityMeasurementV1["hardFailures"],
    reviewReasons: input.score.reviewReasons ?? [],
  });
}
