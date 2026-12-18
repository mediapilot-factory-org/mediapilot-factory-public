import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildGoldenCorpusReport,
  evaluateGoldenPreflight,
  evaluateGoldenScore,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  renderGoldenCorpusReportMarkdown,
  type EditorialScorePolicyV1,
  type GoldenDecision,
} from "../src/index.js";

function dimensions(
  policy: EditorialScorePolicyV1,
  total: number,
) {
  let remaining = total;

  return policy.dimensions.map((dimension) => {
    const score = Math.min(
      dimension.weight,
      remaining,
    );

    remaining -= score;

    return {
      key: dimension.key,
      score,
      notes: ["Deterministic report test."],
    };
  });
}

test("builds the complete canonical report", async () => {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);

  const preflights = manifests.corpus.cases.map(
    (corpusCase) => {
      const fixture = fixtures.cases.find(
        (item) => item.caseId === corpusCase.id,
      );

      assert.ok(fixture);

      return evaluateGoldenPreflight(
        corpusCase,
        fixture,
      );
    },
  );

  const scores = manifests.corpus.cases
    .filter(
      (item) => item.expectedExecution === "GENERATE",
    )
    .map((item) => {
      const expected =
        item.expectedDecision as GoldenDecision;
      const total = expected === "PASS" ? 90 : 75;

      return evaluateGoldenScore(manifests.policy, {
        caseId: item.id,
        expectedDecision: expected,
        dimensions: dimensions(
          manifests.policy,
          total,
        ),
        hardFailures: [],
      });
    });

  const report = buildGoldenCorpusReport({
    manifests,
    preflights,
    scores,
    generatedAt: "2026-07-24T12:00:00.000Z",
    mode: "OFFLINE",
  });

  assert.deepEqual(report.summary, {
    total: 10,
    generated: 8,
    blocked: 2,
    pass: 4,
    review: 4,
    fail: 2,
    expectedMatched: 10,
    minimumGeneratedScore: 75,
    editorialThresholdReached: true,
  });

  assert.equal(report.provider, "Z.AI");
  assert.equal(report.model, "GLM 5.2");

  const markdown =
    renderGoldenCorpusReportMarkdown(report);

  assert.match(
    markdown,
    /Golden Corpus Report v1/,
  );
  assert.match(
    markdown,
    /Editorial threshold reached: YES/,
  );
});

test("uses the selected provider identity for a live report", async () => {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);

  const preflights = manifests.corpus.cases.map(
    (corpusCase) => {
      const fixture = fixtures.cases.find(
        (item) => item.caseId === corpusCase.id,
      );

      assert.ok(fixture);

      return evaluateGoldenPreflight(
        corpusCase,
        fixture,
      );
    },
  );

  const scores = manifests.corpus.cases
    .filter(
      (item) => item.expectedExecution === "GENERATE",
    )
    .map((item) =>
      evaluateGoldenScore(manifests.policy, {
        caseId: item.id,
        expectedDecision:
          item.expectedDecision,
        dimensions: dimensions(
          manifests.policy,
          item.expectedDecision === "PASS"
            ? 90
            : 75,
        ),
        hardFailures: [],
      })
    );

  const report = buildGoldenCorpusReport({
    manifests,
    preflights,
    scores,
    generatedAt:
      "2026-07-27T12:00:00.000Z",
    mode: "LIVE",
    providerIdentity: {
      provider: "OpenAI",
      model: "GPT-5.6 Luna",
    },
  });

  assert.equal(report.provider, "OpenAI");
  assert.equal(report.model, "GPT-5.6 Luna");
});
