import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  auditScriptOutput,
  type ScriptOutputAuditResultV1,
} from "./audit-script-output.js";
import {
  evaluateGoldenScore,
  type GoldenDimensionScoreV1,
  type GoldenScoreResultV1,
} from "./evaluate-golden-score.js";
import {
  applyGoldenReviewGates,
  deriveGoldenReviewReasons,
} from "./golden-review-gates.js";
import type {
  GoldenFactIdentityScopeV1,
} from "./golden-fact-identity-scope.js";
import type {
  EditorialScorePolicyV1,
  GoldenCorpusCaseV1,
} from "./golden-manifests.js";
import {
  evaluateGoldenPreflight,
  type GoldenPreflightResultV1,
  type GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";

export interface EvaluateGeneratedGoldenCaseInputV1 {
  readonly policy: EditorialScorePolicyV1;
  readonly corpusCase: GoldenCorpusCaseV1;
  readonly fixture: GoldenStoryFixtureV1;
  readonly factIdentityScope:
    GoldenFactIdentityScopeV1;
  readonly output: ScriptOutputV1;
  readonly dimensions: readonly GoldenDimensionScoreV1[];
  readonly additionalHardFailures?: readonly string[];
}

export interface GeneratedGoldenCaseEvaluationV1 {
  readonly preflight: GoldenPreflightResultV1;
  readonly audit: ScriptOutputAuditResultV1;
  readonly score: GoldenScoreResultV1;
}

export function evaluateGeneratedGoldenCase(
  input: EvaluateGeneratedGoldenCaseInputV1,
): GeneratedGoldenCaseEvaluationV1 {
  if (input.fixture.caseId !== input.corpusCase.id) {
    throw new Error("Corpus case and fixture identifiers must match.");
  }

  if (
    input.factIdentityScope.caseId !==
    input.fixture.caseId
  ) {
    throw new Error(
      "Golden fact identity scope and fixture identifiers must match.",
    );
  }

  const preflight = evaluateGoldenPreflight(
    input.corpusCase,
    input.fixture,
  );

  if (preflight.execution !== "GENERATE") {
    throw new Error(
      `Blocked case ${input.corpusCase.id} cannot evaluate a generated output.`,
    );
  }

  const audit = auditScriptOutput({
    output: input.output,
    allowedFactIds:
      input.factIdentityScope.allowedFactIds,
    rejectedFactIds:
      input.factIdentityScope.rejectedFactIds,
  });

  const hardFailures = [
    ...new Set([
      ...audit.hardFailures,
      ...(input.additionalHardFailures ?? []),
    ]),
  ];

  const baseScore = evaluateGoldenScore(input.policy, {
    caseId: input.corpusCase.id,
    expectedDecision: input.corpusCase.expectedDecision,
    dimensions: input.dimensions,
    hardFailures,
  });

  const score = applyGoldenReviewGates(
    baseScore,
    deriveGoldenReviewReasons(
      input.corpusCase,
      input.fixture,
    ),
  );

  return Object.freeze({
    preflight,
    audit,
    score,
  });
}
