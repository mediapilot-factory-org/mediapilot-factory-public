import {
  mkdir,
  writeFile,
} from "node:fs/promises";

import {
  canonicalJson,
} from "./canonical-json.js";
import {
  evaluateGoldenScore,
  type GoldenDimensionScoreV1,
} from "./evaluate-golden-score.js";
import {
  buildGoldenCorpusReport,
  renderGoldenCorpusReportMarkdown,
  type GoldenCorpusReportV1,
} from "./golden-report.js";
import {
  loadGoldenManifestBundle,
  type EditorialScorePolicyV1,
  type GoldenDecision,
} from "./golden-manifests.js";
import {
  evaluateGoldenPreflight,
  loadGoldenStoryFixtures,
} from "./golden-story-fixtures.js";

const offlineReportTimestamp =
  "2026-07-24T00:00:00.000Z";

function offlineScoreForDecision(
  decision: GoldenDecision,
): number {
  switch (decision) {
    case "PASS":
      return 90;

    case "REVIEW":
      return 75;

    case "FAIL":
      return 60;
  }
}

function dimensionScores(
  policy: EditorialScorePolicyV1,
  total: number,
): readonly GoldenDimensionScoreV1[] {
  let remaining = total;

  const scores = policy.dimensions.map((dimension) => {
    const score = Math.min(
      dimension.weight,
      remaining,
    );

    remaining -= score;

    return Object.freeze({
      key: dimension.key,
      score,
      notes: Object.freeze([
        "Deterministic offline contract proof.",
      ]),
    });
  });

  if (remaining !== 0) {
    throw new Error(
      "Offline score exceeds the editorial policy capacity.",
    );
  }

  return Object.freeze(scores);
}

export async function runOfflineGoldenEvaluation(
  generatedAt = offlineReportTimestamp,
): Promise<GoldenCorpusReportV1> {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(
    manifests,
  );

  const preflights = manifests.corpus.cases.map(
    (corpusCase) => {
      const fixture = fixtures.cases.find(
        (candidate) =>
          candidate.caseId === corpusCase.id,
      );

      if (!fixture) {
        throw new Error(
          `Missing fixture for ${corpusCase.id}.`,
        );
      }

      return evaluateGoldenPreflight(
        corpusCase,
        fixture,
      );
    },
  );

  const scores = manifests.corpus.cases
    .filter(
      (corpusCase) =>
        corpusCase.expectedExecution === "GENERATE",
    )
    .map((corpusCase) =>
      evaluateGoldenScore(manifests.policy, {
        caseId: corpusCase.id,
        expectedDecision:
          corpusCase.expectedDecision,
        dimensions: dimensionScores(
          manifests.policy,
          offlineScoreForDecision(
            corpusCase.expectedDecision,
          ),
        ),
        hardFailures: [],
      })
    );

  return buildGoldenCorpusReport({
    manifests,
    preflights,
    scores,
    generatedAt,
    mode: "OFFLINE",
  });
}

export async function writeGoldenCorpusReport(
  report: GoldenCorpusReportV1,
  directory: URL,
): Promise<void> {
  await mkdir(directory, {
    recursive: true,
  });

  await Promise.all([
    writeFile(
      new URL(
        "golden-corpus-offline.v1.json",
        directory,
      ),
      `${canonicalJson(report)}\n`,
      "utf8",
    ),

    writeFile(
      new URL(
        "golden-corpus-offline.v1.md",
        directory,
      ),
      renderGoldenCorpusReportMarkdown(report),
      "utf8",
    ),
  ]);
}