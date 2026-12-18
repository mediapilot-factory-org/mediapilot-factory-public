import type {
  GoldenDecision,
  GoldenExecution,
  GoldenManifestBundleV1,
} from "./golden-manifests.js";
import type {
  GoldenFactAuditEvidenceV1,
} from "./golden-fact-audit-evidence.js";

export type GoldenApprovalRecommendation =
  | "APPROVE"
  | "HUMAN_REVIEW"
  | "REJECT";

export interface GoldenLiveCaseEvidenceV1 {
  readonly caseId: string;
  readonly execution: GoldenExecution;
  readonly decision: GoldenDecision;
  readonly providerCallCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costAmountMinor: number;
  readonly currency: string | null;
  readonly scriptVersionId: string | null;
  readonly scriptVersionStatus: "REVIEW" | null;
  readonly factAudit:
    GoldenFactAuditEvidenceV1 | null;
}

export interface GoldenLiveEvidenceV1 {
  readonly schemaVersion: 1;
  readonly cases: readonly Readonly<
    GoldenLiveCaseEvidenceV1 & {
      readonly recommendation:
        GoldenApprovalRecommendation;
    }
  >[];
  readonly summary: Readonly<{
    totalCases: number;
    generatedCases: number;
    blockedCases: number;
    providerCalls: number;
    inputTokens: number;
    outputTokens: number;
    costAmountMinor: number;
    currency: string;
    approveRecommendations: number;
    humanReviewRecommendations: number;
    rejectRecommendations: number;
    exactCostMeasured: true;
  }>;
}

function integer(
  value: number,
  name: string,
  minimum = 0,
): number {
  if (
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw new Error(
      `${name} must be a safe integer greater than or equal to ${minimum}.`,
    );
  }

  return value;
}

function recommendation(
  decision: GoldenDecision,
): GoldenApprovalRecommendation {
  switch (decision) {
    case "PASS":
      return "APPROVE";

    case "REVIEW":
      return "HUMAN_REVIEW";

    case "FAIL":
      return "REJECT";
  }
}

export function buildGoldenLiveEvidence(
  manifests: GoldenManifestBundleV1,
  inputs: readonly GoldenLiveCaseEvidenceV1[],
): GoldenLiveEvidenceV1 {
  if (inputs.length !== manifests.corpus.cases.length) {
    throw new Error(
      "Live evidence must contain exactly one result per corpus case.",
    );
  }

  const byId = new Map(
    inputs.map((item) => [item.caseId, item]),
  );

  if (byId.size !== inputs.length) {
    throw new Error(
      "Live evidence case identifiers must be unique.",
    );
  }

  const cases = manifests.corpus.cases.map(
    (corpusCase) => {
      const input = byId.get(corpusCase.id);

      if (!input) {
        throw new Error(
          `Missing live evidence for ${corpusCase.id}.`,
        );
      }

      if (
        input.execution !==
        corpusCase.expectedExecution
      ) {
        throw new Error(
          `Execution mismatch for ${corpusCase.id}.`,
        );
      }

      const providerCallCount = integer(
        input.providerCallCount,
        "providerCallCount",
      );
      const inputTokens = integer(
        input.inputTokens,
        "inputTokens",
      );
      const outputTokens = integer(
        input.outputTokens,
        "outputTokens",
      );
      const costAmountMinor = integer(
        input.costAmountMinor,
        "costAmountMinor",
      );

      if (input.execution === "BLOCK") {
        if (
          providerCallCount !== 0 ||
          inputTokens !== 0 ||
          outputTokens !== 0 ||
          costAmountMinor !== 0 ||
          input.currency !== null ||
          input.scriptVersionId !== null ||
          input.scriptVersionStatus !== null ||
          input.factAudit !== null ||
          input.decision !== "FAIL"
        ) {
          throw new Error(
            `Blocked case ${input.caseId} contains live generation evidence.`,
          );
        }
      } else {
        if (
          providerCallCount < 1 ||
          providerCallCount > 3
        ) {
          throw new Error(
            `Generated case ${input.caseId} must contain between 1 and 3 provider calls.`,
          );
        }

        if (
          input.currency === null ||
          !/^[A-Z]{3}$/u.test(input.currency)
        ) {
          throw new Error(
            `Generated case ${input.caseId} has an invalid currency.`,
          );
        }

        if (
          input.scriptVersionId === null ||
          input.scriptVersionId.trim() === "" ||
          input.scriptVersionStatus !== "REVIEW"
        ) {
          throw new Error(
            `Generated case ${input.caseId} must reference a REVIEW ScriptVersion.`,
          );
        }

        if (
          input.factAudit === null ||
          input.factAudit.factIdentitySpace !==
            "RUNTIME"
        ) {
          throw new Error(
            `Generated case ${input.caseId} must contain runtime fact audit evidence.`,
          );
        }
      }

      return Object.freeze({
        ...input,
        providerCallCount,
        inputTokens,
        outputTokens,
        costAmountMinor,
        recommendation:
          recommendation(input.decision),
      });
    },
  );

  const generated = cases.filter(
    (item) => item.execution === "GENERATE",
  );
  const currencies = [
    ...new Set(
      generated.map((item) => item.currency),
    ),
  ];

  const currency = currencies[0];

  if (
    currencies.length !== 1 ||
    typeof currency !== "string"
  ) {
    throw new Error(
      "All generated cases must use one currency.",
    );
  }

  return Object.freeze({
    schemaVersion: 1,
    cases: Object.freeze(cases),
    summary: Object.freeze({
      totalCases: cases.length,
      generatedCases: generated.length,
      blockedCases: cases.length - generated.length,
      providerCalls: generated.reduce(
        (sum, item) =>
          sum + item.providerCallCount,
        0,
      ),
      inputTokens: generated.reduce(
        (sum, item) => sum + item.inputTokens,
        0,
      ),
      outputTokens: generated.reduce(
        (sum, item) => sum + item.outputTokens,
        0,
      ),
      costAmountMinor: generated.reduce(
        (sum, item) =>
          sum + item.costAmountMinor,
        0,
      ),
      currency,
      approveRecommendations: cases.filter(
        (item) =>
          item.recommendation === "APPROVE",
      ).length,
      humanReviewRecommendations: cases.filter(
        (item) =>
          item.recommendation === "HUMAN_REVIEW",
      ).length,
      rejectRecommendations: cases.filter(
        (item) =>
          item.recommendation === "REJECT",
      ).length,
      exactCostMeasured: true,
    }),
  });
}
