import type {
  EditorialScorePolicyV1,
  GoldenDecision,
} from "./golden-manifests.js";

export interface GoldenDimensionScoreV1 {
  readonly key: string;
  readonly score: number;
  readonly notes: readonly string[];
}

export interface GoldenScoreInputV1 {
  readonly caseId: string;
  readonly expectedDecision: GoldenDecision;
  readonly dimensions: readonly GoldenDimensionScoreV1[];
  readonly hardFailures: readonly string[];
}

export interface GoldenQualityMeasurementInputV1 {
  readonly caseId: string;
  readonly dimensions: readonly GoldenDimensionScoreV1[];
  readonly hardFailures: readonly string[];
}

export interface GoldenQualityMeasurementResultV1 {
  readonly caseId: string;
  readonly score: number;
  readonly maximumScore: 100;
  readonly decision: GoldenDecision;
  readonly dimensions: readonly GoldenDimensionScoreV1[];
  readonly hardFailures: readonly string[];
  readonly reviewReasons?: readonly string[];
}

export interface GoldenScoreResultV1 {
  readonly caseId: string;
  readonly score: number;
  readonly maximumScore: 100;
  readonly decision: GoldenDecision;
  readonly expectedDecision: GoldenDecision;
  readonly expectedDecisionMatched: boolean;
  readonly dimensions: readonly GoldenDimensionScoreV1[];
  readonly hardFailures: readonly string[];
  readonly reviewReasons?: readonly string[];
}

function nonBlank(value: string, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must not be blank.`);
  }

  return value.trim();
}

function freezeDimension(
  value: GoldenDimensionScoreV1,
): GoldenDimensionScoreV1 {
  return Object.freeze({
    key: value.key,
    score: value.score,
    notes: Object.freeze([...value.notes]),
  });
}

export function measureGoldenQuality(
  policy: EditorialScorePolicyV1,
  input: GoldenQualityMeasurementInputV1,
): GoldenQualityMeasurementResultV1 {
  const caseId = nonBlank(input.caseId, "caseId");
  const dimensionScores = new Map<string, GoldenDimensionScoreV1>();

  for (const dimension of input.dimensions) {
    const key = nonBlank(dimension.key, "dimension.key");

    if (dimensionScores.has(key)) {
      throw new Error(`Duplicate score dimension: ${key}.`);
    }

    const policyDimension = policy.dimensions.find(
      (candidate) => candidate.key === key,
    );

    if (!policyDimension) {
      throw new Error(`Unknown score dimension: ${key}.`);
    }

    if (
      !Number.isSafeInteger(dimension.score) ||
      dimension.score < 0 ||
      dimension.score > policyDimension.weight
    ) {
      throw new Error(
        `${key} score must be an integer between 0 and ${policyDimension.weight}.`,
      );
    }

    const notes = dimension.notes.map((note, index) =>
      nonBlank(note, `${key}.notes[${index}]`)
    );

    dimensionScores.set(
      key,
      freezeDimension({
        key,
        score: dimension.score,
        notes,
      }),
    );
  }

  if (dimensionScores.size !== policy.dimensions.length) {
    throw new Error("Every score policy dimension must be evaluated.");
  }

  const orderedDimensions = policy.dimensions.map((dimension) => {
    const score = dimensionScores.get(dimension.key);

    if (!score) {
      throw new Error(
        `Missing score dimension: ${dimension.key}.`,
      );
    }

    return score;
  });

  const hardFailures = input.hardFailures.map(
    (failure, index) =>
      nonBlank(failure, `hardFailures[${index}]`),
  );

  if (new Set(hardFailures).size !== hardFailures.length) {
    throw new Error("Hard failure codes must be unique.");
  }

  for (const failure of hardFailures) {
    if (!policy.hardFailures.includes(failure)) {
      throw new Error(`Unknown hard failure code: ${failure}.`);
    }
  }

  const score = orderedDimensions.reduce(
    (total, dimension) => total + dimension.score,
    0,
  );

  let decision: GoldenDecision;

  if (hardFailures.length > 0) {
    decision = "FAIL";
  } else if (score >= policy.thresholds.pass) {
    decision = "PASS";
  } else if (score >= policy.thresholds.review) {
    decision = "REVIEW";
  } else {
    decision = "FAIL";
  }

  return Object.freeze({
    caseId,
    score,
    maximumScore: 100,
    decision,
    dimensions: Object.freeze(orderedDimensions),
    hardFailures: Object.freeze(hardFailures),
  });
}

export function evaluateGoldenScore(
  policy: EditorialScorePolicyV1,
  input: GoldenScoreInputV1,
): GoldenScoreResultV1 {
  const measured = measureGoldenQuality(policy, input);
  return Object.freeze({
    ...measured,
    expectedDecision: input.expectedDecision,
    expectedDecisionMatched:
      measured.decision === input.expectedDecision,
  });
}
