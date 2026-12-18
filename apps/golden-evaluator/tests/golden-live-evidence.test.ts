import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildGoldenLiveEvidence,
  loadGoldenManifestBundle,
  type GoldenLiveCaseEvidenceV1,
} from "../src/index.js";

test("aggregates exact live usage and cost", async () => {
  const manifests =
    await loadGoldenManifestBundle();

  const inputs: GoldenLiveCaseEvidenceV1[] =
    manifests.corpus.cases.map(
      (corpusCase, index) => {
        if (
          corpusCase.expectedExecution === "BLOCK"
        ) {
          return {
            caseId: corpusCase.id,
            execution: "BLOCK",
            decision: "FAIL",
            providerCallCount: 0,
            inputTokens: 0,
            outputTokens: 0,
            costAmountMinor: 0,
            currency: null,
            scriptVersionId: null,
            scriptVersionStatus: null,
            factAudit: null,
          };
        }

        return {
          caseId: corpusCase.id,
          execution: "GENERATE",
          decision:
            corpusCase.expectedDecision,
          providerCallCount: 1,
          inputTokens: 100,
          outputTokens: 50,
          costAmountMinor: 2,
          currency: "USD",
          scriptVersionId:
            `script-version-${index}`,
          scriptVersionStatus: "REVIEW",
          factAudit: {
            factIdentitySpace: "RUNTIME",
            unauthorizedFactIds: [],
            unauthorizedFactIdsTruncated: false,
            affectedSectionIndexes: [],
            affectedSectionIndexesTruncated: false,
          },
        };
      },
    );

  const evidence = buildGoldenLiveEvidence(
    manifests,
    inputs,
  );

  assert.deepEqual(evidence.summary, {
    totalCases: 10,
    generatedCases: 8,
    blockedCases: 2,
    providerCalls: 8,
    inputTokens: 800,
    outputTokens: 400,
    costAmountMinor: 16,
    currency: "USD",
    approveRecommendations: 4,
    humanReviewRecommendations: 4,
    rejectRecommendations: 2,
    exactCostMeasured: true,
  });

  for (
    const item of evidence.cases.filter(
      (candidate) =>
        candidate.execution === "GENERATE",
    )
  ) {
    assert.equal(
      item.factAudit?.factIdentitySpace,
      "RUNTIME",
    );
    assert.deepEqual(
      item.factAudit?.unauthorizedFactIds,
      [],
    );
    assert.deepEqual(
      item.factAudit?.affectedSectionIndexes,
      [],
    );
  }
});

test("forbids provider calls for blocked cases", async () => {
  const manifests =
    await loadGoldenManifestBundle();

  const inputs = manifests.corpus.cases.map(
    (corpusCase, index) => ({
      caseId: corpusCase.id,
      execution: corpusCase.expectedExecution,
      decision: corpusCase.expectedDecision,
      providerCallCount:
        corpusCase.expectedExecution === "BLOCK"
          ? 1
          : 1,
      inputTokens:
        corpusCase.expectedExecution === "BLOCK"
          ? 0
          : 100,
      outputTokens:
        corpusCase.expectedExecution === "BLOCK"
          ? 0
          : 50,
      costAmountMinor:
        corpusCase.expectedExecution === "BLOCK"
          ? 0
          : 2,
      currency:
        corpusCase.expectedExecution === "BLOCK"
          ? null
          : "USD",
      scriptVersionId:
        corpusCase.expectedExecution === "BLOCK"
          ? null
          : `script-version-${index}`,
      scriptVersionStatus:
        corpusCase.expectedExecution === "BLOCK"
          ? null
          : "REVIEW",
      factAudit:
        corpusCase.expectedExecution === "BLOCK"
          ? null
          : {
              factIdentitySpace:
                "RUNTIME" as const,
              unauthorizedFactIds: [],
              unauthorizedFactIdsTruncated:
                false,
              affectedSectionIndexes: [],
              affectedSectionIndexesTruncated:
                false,
            },
    })) as GoldenLiveCaseEvidenceV1[];

  assert.throws(
    () => buildGoldenLiveEvidence(
      manifests,
      inputs,
    ),
    /Blocked case/,
  );
});
