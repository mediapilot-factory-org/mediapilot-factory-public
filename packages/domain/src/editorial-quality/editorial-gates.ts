import {
  evaluatePolicyV1,
  publishPolicyVersionV1,
  type CanonicalJsonValue,
  type PolicyEvaluationReportV1,
  type PolicyRuleEvaluationV1,
  type PolicyRuleEvaluatorV1,
} from "../policy-engine/policy-engine.js";
import { DomainError } from "../errors.js";
import {
  editorialQualityDimensionDefinitionsV1,
  editorialQualityHardFailureCodesV1,
  rehydrateEditorialQualityMeasurementV1,
  type EditorialQualityMeasurementV1,
} from "./editorial-quality-measurement.js";
import {
  rehydrateEditorialSourceReadinessV1,
  type EditorialSourceReadinessV1,
} from "./editorial-source-readiness.js";

const editorialGateConfigV1 = {
  sourcePolicy: {
    policyId: "mediapilot-editorial-score-v1",
    policySchemaVersion: 1,
    maximumScore: 100,
  },
  thresholds: {
    pass: 85,
    review: 70,
  },
  dimensions: editorialQualityDimensionDefinitionsV1.map((dimension) => ({ ...dimension })),
  hardFailures: [...editorialQualityHardFailureCodesV1],
  sourceReadinessSchemaVersion: "editorial-source-readiness.v1",
} as const;

export const editorialQualityGatePolicyV1 = publishPolicyVersionV1({
  schemaVersion: "policy-version.v1",
  policyId: "mediapilot.editorial-quality-gate",
  policyVersion: "1.0.0",
  status: "PUBLISHED",
  rules: [
    {
      ruleId: "editorial.minimum-quality",
      ruleVersion: "1.0.0",
      impact: "BLOCKING",
      config: editorialGateConfigV1,
    },
    {
      ruleId: "editorial.review-required",
      ruleVersion: "1.0.0",
      impact: "WARNING",
      config: editorialGateConfigV1,
    },
  ],
});

export interface EvaluateEditorialQualityGateV1Input {
  readonly sourceReadiness: EditorialSourceReadinessV1;
  readonly measurement: EditorialQualityMeasurementV1 | null;
}

interface EditorialGateConfigV1 {
  readonly pass: number;
  readonly review: number;
}

interface ResolvedEditorialQualityGateInputV1 {
  readonly sourceReadiness: EditorialSourceReadinessV1;
  readonly measurement: EditorialQualityMeasurementV1 | null;
}

function gateConfig(value: CanonicalJsonValue): EditorialGateConfigV1 {
  const config = value as {
    readonly sourcePolicy?: { readonly policyId?: unknown; readonly policySchemaVersion?: unknown; readonly maximumScore?: unknown };
    readonly thresholds?: { readonly pass?: unknown; readonly review?: unknown };
    readonly dimensions?: readonly { readonly key?: unknown; readonly weight?: unknown }[];
    readonly hardFailures?: readonly unknown[];
    readonly sourceReadinessSchemaVersion?: unknown;
  };
  const sourcePolicy = config.sourcePolicy;
  const thresholds = config.thresholds;
  if (
    sourcePolicy === undefined ||
    sourcePolicy.policyId !== "mediapilot-editorial-score-v1" ||
    sourcePolicy.policySchemaVersion !== 1 ||
    sourcePolicy.maximumScore !== 100 ||
    thresholds === undefined ||
    thresholds.pass !== 85 ||
    thresholds.review !== 70 ||
    !Array.isArray(config.dimensions) ||
    config.dimensions.length !== editorialQualityDimensionDefinitionsV1.length ||
    config.dimensions.some((dimension, index) =>
      dimension.key !== editorialQualityDimensionDefinitionsV1[index]?.key ||
      dimension.weight !== editorialQualityDimensionDefinitionsV1[index]?.weight
    ) ||
    !Array.isArray(config.hardFailures) ||
    config.hardFailures.length !== editorialQualityHardFailureCodesV1.length ||
    config.hardFailures.some((failure, index) => failure !== editorialQualityHardFailureCodesV1[index]) ||
    config.sourceReadinessSchemaVersion !== "editorial-source-readiness.v1"
  ) {
    throw new Error("The published editorial gate configuration is invalid.");
  }
  return { pass: thresholds.pass, review: thresholds.review };
}

function evidence(
  sourceReadiness: EditorialSourceReadinessV1,
  measurement: EditorialQualityMeasurementV1 | null,
  thresholds: EditorialGateConfigV1,
): CanonicalJsonValue {
  const sourceReadinessEvidence = {
    schemaVersion: sourceReadiness.schemaVersion,
    storyId: sourceReadiness.subject.storyId,
    sourceReadinessHash: sourceReadiness.sourceReadinessHash,
    authority: sourceReadiness.authority,
    execution: sourceReadiness.execution,
    reasonCode: sourceReadiness.reasonCode,
    verifiedFactIds: sourceReadiness.verifiedFactIds,
  };
  if (measurement === null) {
    return {
      sourceReadiness: sourceReadinessEvidence,
      qualityMeasurement: null,
      thresholds: { pass: thresholds.pass, review: thresholds.review },
    };
  }
  const dimensions = measurement.dimensions.filter((dimension) =>
    [
      "FACT_TRACEABILITY",
      "EDITORIAL_ORIGINALITY",
      "NARRATIVE_STRUCTURE",
      "EXPECTED_OUTCOME",
    ].includes(dimension.key),
  );
  return {
    sourceReadiness: sourceReadinessEvidence,
    qualityMeasurement: {
      scriptVersionId: measurement.subject.scriptVersionId,
      measurementHash: measurement.measurementHash,
      authority: measurement.authority,
    },
    scriptVersionId: measurement.subject.scriptVersionId,
    measurementHash: measurement.measurementHash,
    authority: measurement.authority,
    score: measurement.score,
    maximumScore: 100,
    thresholds: { pass: thresholds.pass, review: thresholds.review },
    hardFailures: measurement.hardFailures,
    reviewReasons: measurement.reviewReasons,
    dimensions,
  };
}

function resolveInput(
  input: EvaluateEditorialQualityGateV1Input,
): ResolvedEditorialQualityGateInputV1 {
  const sourceReadiness = rehydrateEditorialSourceReadinessV1(input.sourceReadiness);
  if (sourceReadiness.execution === "BLOCK") {
    return { sourceReadiness, measurement: null };
  }
  if (input.measurement === null || input.measurement === undefined) {
    throw new DomainError(
      "EDITORIAL_QUALITY_MEASUREMENT_INVALID",
      "A GENERATE EditorialSourceReadiness requires an EditorialQualityMeasurement.",
    );
  }
  return {
    sourceReadiness,
    measurement: rehydrateEditorialQualityMeasurementV1(input.measurement),
  };
}

function isBlocked(measurement: EditorialQualityMeasurementV1, config: EditorialGateConfigV1): boolean {
  return measurement.hardFailures.length > 0 || measurement.score < config.review;
}

const minimumQualityEvaluatorV1: PolicyRuleEvaluatorV1<EvaluateEditorialQualityGateV1Input> = {
  ruleId: "editorial.minimum-quality",
  ruleVersion: "1.0.0",
  evaluate: ({ input, config }): PolicyRuleEvaluationV1 => {
    const thresholds = gateConfig(config);
    const resolved = resolveInput(input);
    const { sourceReadiness, measurement } = resolved;
    if (sourceReadiness.execution === "BLOCK") {
      if (sourceReadiness.reasonCode === "INSUFFICIENT_VERIFIED_FACTS") {
        return {
          outcome: "FAIL",
          explanationCode: "EDITORIAL_INSUFFICIENT_VERIFIED_SOURCES",
          explanation: "Golden preflight blocked generation because the Story has insufficient verified facts.",
          correctiveAction: "Obtain sufficient verified facts or correct the Story before attempting a new generation.",
          evidence: evidence(sourceReadiness, null, thresholds),
        };
      }
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_SOURCE_NOT_READY",
        explanation: "Golden preflight blocked generation before an editorial quality measurement could exist.",
        correctiveAction: "Correct the Story preflight condition and obtain a new Golden source readiness proof.",
        evidence: evidence(sourceReadiness, null, thresholds),
      };
    }
    if (measurement === null) {
      throw new DomainError("EDITORIAL_QUALITY_MEASUREMENT_INVALID", "A generated editorial gate input requires a measurement.");
    }
    if (measurement.hardFailures.includes("UNTRACEABLE_FACT")) {
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_SOURCE_TRACEABILITY_REQUIRED",
        explanation: "The script contains an untraceable fact and cannot pass editorial quality control.",
        correctiveAction: "Restore source traceability for every asserted fact and obtain a new Golden measurement.",
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    if (measurement.hardFailures.length > 0) {
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_HARD_FAILURE",
        explanation: "The authoritative Golden measurement contains an editorial hard failure.",
        correctiveAction: "Correct the reported editorial hard failure and obtain a new Golden measurement.",
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    if (measurement.score < thresholds.review) {
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_MINIMUM_QUALITY_NOT_MET",
        explanation: "The authoritative Golden score is below the blocking editorial quality threshold.",
        correctiveAction: "Improve the script until its Golden score reaches the minimum quality threshold and evaluate again.",
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    return {
      outcome: "PASS",
      explanationCode: "EDITORIAL_MINIMUM_QUALITY_MET",
      explanation: "The authoritative Golden measurement meets the blocking editorial quality threshold.",
      correctiveAction: null,
      evidence: evidence(sourceReadiness, measurement, thresholds),
    };
  },
};

const reviewRequiredEvaluatorV1: PolicyRuleEvaluatorV1<EvaluateEditorialQualityGateV1Input> = {
  ruleId: "editorial.review-required",
  ruleVersion: "1.0.0",
  evaluate: ({ input, config }): PolicyRuleEvaluationV1 => {
    const thresholds = gateConfig(config);
    const resolved = resolveInput(input);
    const { sourceReadiness, measurement } = resolved;
    if (sourceReadiness.execution === "BLOCK") {
      return {
        outcome: "PASS",
        explanationCode: "EDITORIAL_REVIEW_NOT_APPLICABLE",
        explanation: "Golden preflight already blocked generation before editorial review could apply.",
        correctiveAction: null,
        evidence: evidence(sourceReadiness, null, thresholds),
      };
    }
    if (measurement === null) {
      throw new DomainError("EDITORIAL_QUALITY_MEASUREMENT_INVALID", "A generated editorial gate input requires a measurement.");
    }
    if (isBlocked(measurement, thresholds)) {
      return {
        outcome: "PASS",
        explanationCode: "EDITORIAL_REVIEW_NOT_APPLICABLE",
        explanation: "The editorial measurement is already blocked by the minimum-quality gate.",
        correctiveAction: null,
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    if (measurement.score < thresholds.pass) {
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_REVIEW_SCORE_RANGE",
        explanation: "The authoritative Golden score requires editorial review before proceeding.",
        correctiveAction: "Complete editorial review or improve the script to the pass threshold and obtain a new Golden measurement.",
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    if (measurement.reviewReasons.length > 0) {
      return {
        outcome: "FAIL",
        explanationCode: "EDITORIAL_REVIEW_REASON_PRESENT",
        explanation: "The authoritative Golden measurement requires editorial review for its declared reason codes.",
        correctiveAction: "Complete the required editorial review and obtain a new Golden measurement if the script changes.",
        evidence: evidence(sourceReadiness, measurement, thresholds),
      };
    }
    return {
      outcome: "PASS",
      explanationCode: "EDITORIAL_REVIEW_NOT_REQUIRED",
      explanation: "The authoritative Golden measurement does not require editorial review.",
      correctiveAction: null,
      evidence: evidence(sourceReadiness, measurement, thresholds),
    };
  },
};

export function evaluateEditorialQualityGateV1(
  input: EvaluateEditorialQualityGateV1Input,
): PolicyEvaluationReportV1 {
  return evaluatePolicyV1({
    policy: editorialQualityGatePolicyV1,
    input,
    evaluators: [minimumQualityEvaluatorV1, reviewRequiredEvaluatorV1],
  });
}
