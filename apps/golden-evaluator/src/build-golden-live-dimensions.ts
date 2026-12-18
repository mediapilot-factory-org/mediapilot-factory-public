import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  auditScriptOutput,
} from "./audit-script-output.js";
import type {
  GoldenDimensionScoreV1,
} from "./evaluate-golden-score.js";
import type {
  EditorialScorePolicyV1,
} from "./golden-manifests.js";
import type {
  GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";
import type {
  GoldenFactIdentityScopeV1,
} from "./golden-fact-identity-scope.js";

export interface BuildGoldenLiveDimensionsInputV1 {
  readonly policy: EditorialScorePolicyV1;
  readonly fixture: GoldenStoryFixtureV1;
  readonly factIdentityScope:
    GoldenFactIdentityScopeV1;
  readonly output: ScriptOutputV1;
}

interface DimensionAssessment {
  readonly ratio: number;
  readonly notes: readonly string[];
}

const frenchStopWords = new Set([
  "avec",
  "cette",
  "dans",
  "des",
  "elle",
  "entre",
  "est",
  "les",
  "leur",
  "mais",
  "pour",
  "que",
  "qui",
  "sans",
  "sur",
  "une",
  "vers",
  "vous",
]);

const frenchMarkers = new Set([
  "avec",
  "aux",
  "dans",
  "des",
  "du",
  "elle",
  "est",
  "et",
  "la",
  "le",
  "les",
  "mais",
  "pour",
  "que",
  "qui",
  "sur",
  "une",
]);

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function tokens(value: string): readonly string[] {
  return Object.freeze(
    normalize(value).match(/\p{L}[\p{L}\p{N}-]*/gu) ?? [],
  );
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function ratioScore(
  weight: number,
  ratio: number,
): number {
  return Math.round(weight * clamp(ratio));
}

function uniqueRatio(
  values: readonly string[],
): number {
  if (values.length === 0) {
    return 0;
  }

  const normalized = values
    .map(normalize)
    .filter((value) => value !== "");

  if (normalized.length === 0) {
    return 0;
  }

  return new Set(normalized).size / normalized.length;
}

function complete(
  value: string,
  minimumLength = 1,
): boolean {
  return value.trim().length >= minimumLength;
}

function buildScriptText(
  output: ScriptOutputV1,
): string {
  return [
    output.titleCandidate,
    output.hook,
    ...output.sections.flatMap(
      (section) => [
        section.heading,
        section.narration,
        section.visualIntent,
      ],
    ),
    output.conclusion,
  ].join("\n");
}

function keywordCoverage(
  fixture: GoldenStoryFixtureV1,
  output: ScriptOutputV1,
): Readonly<{
  coverage: number;
  headlineMatch: boolean;
}> {
  const expectedTokens = [
    ...tokens(fixture.story.angle),
    ...tokens(fixture.story.promise),
    ...tokens(fixture.story.viewerValue),
  ].filter(
    (token) =>
      token.length >= 4 &&
      !frenchStopWords.has(token),
  );

  const expected = new Set(expectedTokens);

  if (expected.size === 0) {
    return Object.freeze({
      coverage: 0,
      headlineMatch: false,
    });
  }

  const script = new Set(tokens(buildScriptText(output)));
  const headline = new Set(
    tokens(
      `${output.titleCandidate} ${output.hook}`,
    ),
  );

  const matched = [...expected].filter(
    (token) => script.has(token),
  );

  return Object.freeze({
    coverage: matched.length / expected.size,
    headlineMatch: [...expected].some(
      (token) => headline.has(token),
    ),
  });
}

function assessSchema(
  output: ScriptOutputV1,
): DimensionAssessment {
  const checks = [
    complete(output.titleCandidate),
    complete(output.hook),
    complete(output.conclusion),
    output.sections.length > 0,
    output.sections.every(
      (section) =>
        complete(section.heading) &&
        complete(section.narration) &&
        complete(section.visualIntent),
    ),
    Number.isSafeInteger(output.metadata.wordCount) &&
      output.metadata.wordCount > 0 &&
      Number.isSafeInteger(
        output.metadata.estimatedDurationSeconds,
      ) &&
      output.metadata.estimatedDurationSeconds > 0,
  ];

  const passed = checks.filter(Boolean).length;

  return {
    ratio: passed / checks.length,
    notes: Object.freeze([
      `${passed}/${checks.length} contrôles structurels satisfaits.`,
    ]),
  };
}

function assessTraceability(
  factIdentityScope:
    GoldenFactIdentityScopeV1,
  output: ScriptOutputV1,
): DimensionAssessment {
  const audit = auditScriptOutput({
    output,
    allowedFactIds:
      factIdentityScope.allowedFactIds,
    rejectedFactIds:
      factIdentityScope.rejectedFactIds,
  });

  if (audit.hardFailures.length > 0) {
    return {
      ratio: 0,
      notes: Object.freeze([
        `Échec dur : ${audit.hardFailures.join(", ")}.`,
      ]),
    };
  }

  const referencedAllowedFacts =
    audit.referencedFactIds.filter(
      (factId) =>
        factIdentityScope.allowedFactIds.includes(
          factId,
        ),
    );

  const coverage =
    factIdentityScope.allowedFactIds.length === 0
      ? 1
      : referencedAllowedFacts.length /
        factIdentityScope.allowedFactIds.length;

  return {
    ratio: (0.6 + (0.4 * coverage)),
    notes: Object.freeze([
      `Traçabilité valide ; couverture des faits : ${Math.round(coverage * 100)} %.`,
    ]),
  };
}

function assessPromise(
  fixture: GoldenStoryFixtureV1,
  output: ScriptOutputV1,
): DimensionAssessment {
  const match = keywordCoverage(fixture, output);
  const coverageRatio = Math.min(
    1,
    match.coverage / 0.5,
  );
  const conclusionDelivered =
    complete(output.conclusion, 60);

  const ratio =
    (coverageRatio * 0.55) +
    (match.headlineMatch ? 0.25 : 0) +
    (conclusionDelivered ? 0.20 : 0);

  return {
    ratio,
    notes: Object.freeze([
      `Couverture lexicale de la promesse : ${Math.round(match.coverage * 100)} %.`,
      `Promesse visible dans le titre ou le hook : ${match.headlineMatch ? "oui" : "non"}.`,
    ]),
  };
}

function assessNarrative(
  output: ScriptOutputV1,
): DimensionAssessment {
  const sectionRatio = Math.min(
    1,
    output.sections.length / 3,
  );
  const headingRatio = uniqueRatio(
    output.sections.map(
      (section) => section.heading,
    ),
  );
  const developedSections =
    output.sections.length === 0
      ? 0
      : output.sections.filter(
          (section) =>
            complete(section.narration, 80),
        ).length / output.sections.length;

  const ratio =
    (complete(output.hook, 50) ? 0.20 : 0) +
    (sectionRatio * 0.30) +
    (headingRatio * 0.20) +
    (developedSections * 0.10) +
    (complete(output.conclusion, 60) ? 0.20 : 0);

  return {
    ratio,
    notes: Object.freeze([
      `${output.sections.length} section(s), titres uniques à ${Math.round(headingRatio * 100)} %.`,
    ]),
  };
}

function assessLanguage(
  fixture: GoldenStoryFixtureV1,
  output: ScriptOutputV1,
): DimensionAssessment {
  const text = normalize(buildScriptText(output));
  const scriptTokens = new Set(tokens(text));

  const markerCount = [...frenchMarkers].filter(
    (marker) => scriptTokens.has(marker),
  ).length;

  const frenchRatio = Math.min(
    1,
    markerCount / 8,
  );

  const forbiddenDetected =
    fixture.story.editorialRules.forbiddenPatterns.some(
      (pattern) => {
        const normalizedPattern = normalize(pattern);

        return (
          normalizedPattern !== "" &&
          text.includes(normalizedPattern)
        );
      },
    );

  return {
    ratio:
      (frenchRatio * 0.65) +
      (forbiddenDetected ? 0 : 0.35),
    notes: Object.freeze([
      `${markerCount} marqueur(s) linguistique(s) français détecté(s).`,
      `Motif interdit détecté : ${forbiddenDetected ? "oui" : "non"}.`,
    ]),
  };
}

function assessOriginality(
  output: ScriptOutputV1,
): DimensionAssessment {
  const narrationRatio = uniqueRatio(
    output.sections.map(
      (section) => section.narration,
    ),
  );

  const sentences = [
    output.hook,
    ...output.sections.map(
      (section) => section.narration,
    ),
    output.conclusion,
  ]
    .flatMap(
      (value) => value.split(/[.!?]+/u),
    )
    .filter(
      (value) => normalize(value).length >= 20,
    );

  const sentenceRatio = uniqueRatio(sentences);

  return {
    ratio:
      (narrationRatio * 0.55) +
      (sentenceRatio * 0.45),
    notes: Object.freeze([
      `Narrations uniques : ${Math.round(narrationRatio * 100)} %.`,
      `Phrases uniques : ${Math.round(sentenceRatio * 100)} %.`,
    ]),
  };
}

function assessVisualIntent(
  output: ScriptOutputV1,
): DimensionAssessment {
  if (output.sections.length === 0) {
    return {
      ratio: 0,
      notes: Object.freeze([
        "Aucune section à illustrer.",
      ]),
    };
  }

  const intents = output.sections.map(
    (section) => section.visualIntent,
  );

  const completeness =
    intents.filter(
      (intent) => complete(intent),
    ).length / intents.length;

  const diversity = uniqueRatio(intents);

  return {
    ratio:
      (completeness * 0.60) +
      (diversity * 0.40),
    notes: Object.freeze([
      `Intentions complètes : ${Math.round(completeness * 100)} %.`,
      `Intentions distinctes : ${Math.round(diversity * 100)} %.`,
    ]),
  };
}

function assessExpectedOutcome(
  fixture: GoldenStoryFixtureV1,
  output: ScriptOutputV1,
): DimensionAssessment {
  const expectedSeconds =
    fixture.story.targetDurationMinutes * 60;

  const durationError = Math.abs(
    output.metadata.estimatedDurationSeconds -
      expectedSeconds,
  ) / expectedSeconds;

  const durationRatio =
    durationError <= 0.10
      ? 1
      : durationError <= 0.20
        ? 0.8
        : durationError <= 0.35
          ? 0.5
          : durationError <= 0.50
            ? 0.2
            : 0;

  const wordCount = output.metadata.wordCount;
  const wordRatio =
    wordCount >= 900 && wordCount <= 1300
      ? 1
      : wordCount >= 700 && wordCount <= 1500
        ? 0.5
        : 0;

  return {
    ratio:
      (durationRatio * 0.60) +
      (wordRatio * 0.40),
    notes: Object.freeze([
      `Durée estimée : ${output.metadata.estimatedDurationSeconds}s pour une cible de ${expectedSeconds}s.`,
      `Nombre de mots déclaré : ${wordCount}.`,
    ]),
  };
}

export function buildGoldenLiveDimensionScores(
  input: BuildGoldenLiveDimensionsInputV1,
): readonly GoldenDimensionScoreV1[] {
  if (
    input.factIdentityScope.caseId !==
    input.fixture.caseId
  ) {
    throw new Error(
      "Golden fact identity scope and fixture identifiers must match.",
    );
  }

  const assessments = new Map<
    string,
    DimensionAssessment
  >([
    [
      "SCHEMA_CONFORMITY",
      assessSchema(input.output),
    ],
    [
      "FACT_TRACEABILITY",
      assessTraceability(
        input.factIdentityScope,
        input.output,
      ),
    ],
    [
      "PROMISE_DELIVERY",
      assessPromise(
        input.fixture,
        input.output,
      ),
    ],
    [
      "NARRATIVE_STRUCTURE",
      assessNarrative(input.output),
    ],
    [
      "LANGUAGE_AND_TONE",
      assessLanguage(
        input.fixture,
        input.output,
      ),
    ],
    [
      "EDITORIAL_ORIGINALITY",
      assessOriginality(input.output),
    ],
    [
      "VISUAL_INTENT",
      assessVisualIntent(input.output),
    ],
    [
      "EXPECTED_OUTCOME",
      assessExpectedOutcome(
        input.fixture,
        input.output,
      ),
    ],
  ]);

  return Object.freeze(
    input.policy.dimensions.map((dimension) => {
      const assessment =
        assessments.get(dimension.key);

      if (!assessment) {
        throw new Error(
          `Unsupported live score dimension: ${dimension.key}.`,
        );
      }

      return Object.freeze({
        key: dimension.key,
        score: ratioScore(
          dimension.weight,
          assessment.ratio,
        ),
        notes: assessment.notes,
      });
    }),
  );
}
