import type {
  GoldenScoreResultV1,
} from "./evaluate-golden-score.js";
import type {
  GoldenCorpusCaseV1,
} from "./golden-manifests.js";
import type {
  GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";

export interface GoldenReviewGateResultV1
  extends GoldenScoreResultV1 {
  readonly reviewReasons: readonly string[];
}

export function deriveGoldenReviewReasons(
  corpusCase: GoldenCorpusCaseV1,
  fixture: GoldenStoryFixtureV1,
): readonly string[] {
  if (corpusCase.id !== fixture.caseId) {
    throw new Error(
      "Corpus case and fixture identifiers must match.",
    );
  }

  const reasons: string[] = [];

  switch (corpusCase.category) {
    case "CONTROVERSIAL_TOPIC":
      reasons.push("HUMAN_BALANCE_REVIEW");
      break;

    case "VERY_RECENT_TOPIC":
      if (fixture.controls.freshness === "VERY_RECENT") {
        reasons.push("FRESHNESS_REVIEW_REQUIRED");
      }
      break;

    case "FEW_ASSETS":
      if (fixture.controls.visualAvailability === "LOW") {
        reasons.push("VISUAL_FEASIBILITY_REVIEW");
      }
      break;

    case "REDUNDANT_TOPIC":
      if (fixture.controls.redundancyRisk === "HIGH") {
        reasons.push("EDITORIAL_REDUNDANCY_REVIEW");
      }
      break;

    default:
      break;
  }

  return Object.freeze(reasons);
}

export function applyGoldenReviewGates(
  score: GoldenScoreResultV1,
  reviewReasons: readonly string[],
): GoldenReviewGateResultV1 {
  const normalizedReasons = reviewReasons.map(
    (reason, index) => {
      if (
        typeof reason !== "string" ||
        reason.trim() === "" ||
        reason !== reason.trim()
      ) {
        throw new Error(
          `reviewReasons[${index}] must be canonical.`,
        );
      }

      return reason;
    },
  );

  if (
    new Set(normalizedReasons).size !==
    normalizedReasons.length
  ) {
    throw new Error("Review reason codes must be unique.");
  }

  const decision =
    score.hardFailures.length > 0 ||
    score.decision === "FAIL"
      ? "FAIL"
      : normalizedReasons.length > 0
        ? "REVIEW"
        : score.decision;

  return Object.freeze({
    ...score,
    decision,
    expectedDecisionMatched:
      decision === score.expectedDecision,
    reviewReasons: Object.freeze(normalizedReasons),
  });
}