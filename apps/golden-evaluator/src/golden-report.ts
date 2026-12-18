import type {
  GoldenDecision,
  GoldenExecution,
  GoldenManifestBundleV1,
} from "./golden-manifests.js";
import type {
  GoldenPreflightResultV1,
} from "./golden-story-fixtures.js";
import type {
  GoldenScoreResultV1,
} from "./evaluate-golden-score.js";

export type GoldenReportMode = "OFFLINE" | "LIVE";

export interface GoldenCaseReportV1 {
  readonly caseId: string;
  readonly category: string;
  readonly title: string;
  readonly expectedDecision: GoldenDecision;
  readonly expectedExecution: GoldenExecution;
  readonly actualExecution: GoldenExecution;
  readonly reasonCode: string | null;
  readonly score: number | null;
  readonly decision: GoldenDecision;
  readonly expectedDecisionMatched: boolean;
  readonly hardFailures: readonly string[];
}

export interface GoldenCorpusReportV1 {
  readonly schemaVersion: 1;
  readonly corpusId: string;
  readonly policyId: string;
  readonly generatedAt: string;
  readonly mode: GoldenReportMode;
  readonly provider: string;
  readonly model: string;
  readonly summary: Readonly<{
    total: number;
    generated: number;
    blocked: number;
    pass: number;
    review: number;
    fail: number;
    expectedMatched: number;
    minimumGeneratedScore: number;
    editorialThresholdReached: boolean;
  }>;
  readonly cases: readonly GoldenCaseReportV1[];
}

export interface GoldenReportProviderIdentityV1 {
  readonly provider: string;
  readonly model: string;
}

export interface BuildGoldenCorpusReportInput {
  readonly manifests: GoldenManifestBundleV1;
  readonly preflights: readonly GoldenPreflightResultV1[];
  readonly scores: readonly GoldenScoreResultV1[];
  readonly generatedAt: string;
  readonly mode: GoldenReportMode;
  readonly providerIdentity?:
    GoldenReportProviderIdentityV1;
}

function uniqueMap<T>(
  values: readonly T[],
  key: (value: T) => string,
  name: string,
): ReadonlyMap<string, T> {
  const result = new Map<string, T>();

  for (const value of values) {
    const id = key(value);

    if (result.has(id)) {
      throw new Error(`Duplicate ${name}: ${id}.`);
    }

    result.set(id, value);
  }

  return result;
}

function validTimestamp(value: string): string {
  const timestamp = new Date(value);

  if (
    !Number.isFinite(timestamp.getTime()) ||
    timestamp.toISOString() !== value
  ) {
    throw new Error("generatedAt must be a canonical ISO timestamp.");
  }

  return value;
}

function nonBlankIdentity(
  value: string,
  name: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} must not be blank.`);
  }

  return value.trim();
}

export function buildGoldenCorpusReport(
  input: BuildGoldenCorpusReportInput,
): GoldenCorpusReportV1 {
  const providerIdentity =
    input.providerIdentity ??
    input.manifests.corpus;

  const preflights = uniqueMap(
    input.preflights,
    (item) => item.caseId,
    "preflight case",
  );
  const scores = uniqueMap(
    input.scores,
    (item) => item.caseId,
    "score case",
  );

  const cases = input.manifests.corpus.cases.map(
    (corpusCase): GoldenCaseReportV1 => {
      const preflight = preflights.get(corpusCase.id);

      if (!preflight) {
        throw new Error(
          `Missing preflight result for ${corpusCase.id}.`,
        );
      }

      if (
        preflight.execution !== corpusCase.expectedExecution
      ) {
        throw new Error(
          `Unexpected execution for ${corpusCase.id}.`,
        );
      }

      if (preflight.execution === "BLOCK") {
        if (scores.has(corpusCase.id)) {
          throw new Error(
            `Blocked case ${corpusCase.id} must not have a score.`,
          );
        }

        const decision: GoldenDecision = "FAIL";

        return Object.freeze({
          caseId: corpusCase.id,
          category: corpusCase.category,
          title: corpusCase.title,
          expectedDecision: corpusCase.expectedDecision,
          expectedExecution: corpusCase.expectedExecution,
          actualExecution: "BLOCK",
          reasonCode: preflight.reasonCode,
          score: null,
          decision,
          expectedDecisionMatched:
            decision === corpusCase.expectedDecision &&
            preflight.reasonCode ===
              corpusCase.expectedReasonCode,
          hardFailures: Object.freeze([]),
        });
      }

      const score = scores.get(corpusCase.id);

      if (!score) {
        throw new Error(
          `Missing score result for ${corpusCase.id}.`,
        );
      }

      if (
        score.expectedDecision !==
        corpusCase.expectedDecision
      ) {
        throw new Error(
          `Expected decision mismatch for ${corpusCase.id}.`,
        );
      }

      return Object.freeze({
        caseId: corpusCase.id,
        category: corpusCase.category,
        title: corpusCase.title,
        expectedDecision: corpusCase.expectedDecision,
        expectedExecution: corpusCase.expectedExecution,
        actualExecution: "GENERATE",
        reasonCode:
          score.decision === "REVIEW"
            ? score.reviewReasons?.[0] ?? null
            : null,
        score: score.score,
        decision: score.decision,
        expectedDecisionMatched:
          score.expectedDecisionMatched,
        hardFailures: Object.freeze([
          ...score.hardFailures,
        ]),
      });
    },
  );

  if (
    preflights.size !== cases.length ||
    scores.size !==
      cases.filter(
        (item) => item.actualExecution === "GENERATE",
      ).length
  ) {
    throw new Error("Report inputs contain unknown case ids.");
  }

  const generatedCases = cases.filter(
    (item) => item.actualExecution === "GENERATE",
  );
  const generatedScores = generatedCases.map((item) => {
    if (item.score === null) {
      throw new Error("Generated case score is missing.");
    }

    return item.score;
  });
  const expectedMatched = cases.filter(
    (item) => item.expectedDecisionMatched,
  ).length;

  return Object.freeze({
    schemaVersion: 1,
    corpusId: input.manifests.corpus.corpusId,
    policyId: input.manifests.policy.policyId,
    generatedAt: validTimestamp(input.generatedAt),
    mode: input.mode,
    provider: nonBlankIdentity(
      providerIdentity.provider,
      "providerIdentity.provider",
    ),
    model: nonBlankIdentity(
      providerIdentity.model,
      "providerIdentity.model",
    ),
    summary: Object.freeze({
      total: cases.length,
      generated: generatedCases.length,
      blocked: cases.length - generatedCases.length,
      pass: cases.filter(
        (item) => item.decision === "PASS",
      ).length,
      review: cases.filter(
        (item) => item.decision === "REVIEW",
      ).length,
      fail: cases.filter(
        (item) => item.decision === "FAIL",
      ).length,
      expectedMatched,
      minimumGeneratedScore:
        Math.min(...generatedScores),
      editorialThresholdReached:
        expectedMatched === cases.length &&
        generatedScores.every(
          (score) =>
            score >= input.manifests.policy.thresholds.review,
        ),
    }),
    cases: Object.freeze(cases),
  });
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|");
}

export function renderGoldenCorpusReportMarkdown(
  report: GoldenCorpusReportV1,
): string {
  const lines = [
    "# MediaPilot Factory — Golden Corpus Report v1",
    "",
    `- Mode: ${report.mode}`,
    `- Provider: ${report.provider}`,
    `- Model: ${report.model}`,
    `- Generated at: ${report.generatedAt}`,
    `- Editorial threshold reached: ${
      report.summary.editorialThresholdReached
        ? "YES"
        : "NO"
    }`,
    "",
    "| Case | Category | Execution | Score | Decision | Expected | Match |",
    "|---|---|---:|---:|---:|---:|---:|",
    ...report.cases.map((item) =>
      [
        `| ${escapeCell(item.caseId)}`,
        escapeCell(item.category),
        item.actualExecution,
        item.score === null ? "N/A" : String(item.score),
        item.decision,
        item.expectedDecision,
        item.expectedDecisionMatched ? "YES" : "NO",
      ].join(" | ") + " |"
    ),
    "",
    `Total: ${report.summary.total}`,
    `Generated: ${report.summary.generated}`,
    `Blocked: ${report.summary.blocked}`,
    `PASS: ${report.summary.pass}`,
    `REVIEW: ${report.summary.review}`,
    `FAIL: ${report.summary.fail}`,
    `Expected matched: ${report.summary.expectedMatched}`,
    `Minimum generated score: ${report.summary.minimumGeneratedScore}`,
    "",
  ];

  return lines.join("\n");
}
