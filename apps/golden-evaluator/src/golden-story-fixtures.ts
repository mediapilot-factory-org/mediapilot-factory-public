import { readFile } from "node:fs/promises";

import type {
  GoldenCorpusCaseV1,
  GoldenExecution,
  GoldenManifestBundleV1,
} from "./golden-manifests.js";

export interface GoldenStoryFixtureV1 {
  readonly caseId: string;
  readonly referenceProfileId: string;
  readonly editorialEligible: boolean;
  readonly story: Readonly<{
    angle: string;
    promise: string;
    whyNow: string;
    viewerValue: string;
    audience: string;
    targetDurationMinutes: number;
    editorialRules: Readonly<{
      tone: string;
      forbiddenPatterns: readonly string[];
    }>;
  }>;
  readonly controls: Readonly<{
    freshness: "STANDARD" | "VERY_RECENT";
    visualAvailability: "NORMAL" | "LOW";
    redundancyRisk: "NONE" | "HIGH";
  }>;
  readonly facts: readonly Readonly<{
    id: string;
    statement: string;
    verificationStatus: "VERIFIED" | "UNVERIFIED";
    sourceIds: readonly string[];
  }>[];
  readonly authorizedSources: readonly string[];
}

export interface GoldenStoryFixtureBundleV1 {
  readonly schemaVersion: 1;
  readonly fixtureSetId: string;
  readonly contentNature: "SYNTHETIC_TEST_DATA";
  readonly cases: readonly GoldenStoryFixtureV1[];
}

export interface GoldenPreflightResultV1 {
  readonly caseId: string;
  readonly execution: GoldenExecution;
  readonly reasonCode: string | null;
  readonly verifiedFactIds: readonly string[];
}

function record(
  value: unknown,
  name: string,
): Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new Error(`${name} must be an object.`);
  }

  return value as Readonly<Record<string, unknown>>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${name} must be a non-blank string.`);
  }

  return value.trim();
}

function list(value: unknown, name: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array.`);
  }

  return value;
}

function stringList(value: unknown, name: string): readonly string[] {
  return Object.freeze(
    list(value, name).map((item, index) =>
      text(item, `${name}[${index}]`)
    ),
  );
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }

  return value as number;
}

function parseFixture(
  value: unknown,
  index: number,
): GoldenStoryFixtureV1 {
  const raw = record(value, `fixtures.cases[${index}]`);
  const story = record(raw["story"], `fixtures.cases[${index}].story`);
  const rules = record(
    story["editorialRules"],
    `fixtures.cases[${index}].story.editorialRules`,
  );
  const controls = record(
    raw["controls"],
    `fixtures.cases[${index}].controls`,
  );

  if (typeof raw["editorialEligible"] !== "boolean") {
    throw new Error("editorialEligible must be boolean.");
  }

  const freshness = text(
    controls["freshness"],
    "controls.freshness",
  );
  const visualAvailability = text(
    controls["visualAvailability"],
    "controls.visualAvailability",
  );
  const redundancyRisk = text(
    controls["redundancyRisk"],
    "controls.redundancyRisk",
  );

  if (
    freshness !== "STANDARD" &&
    freshness !== "VERY_RECENT"
  ) {
    throw new Error("Invalid freshness control.");
  }

  if (
    visualAvailability !== "NORMAL" &&
    visualAvailability !== "LOW"
  ) {
    throw new Error("Invalid visual availability control.");
  }

  if (
    redundancyRisk !== "NONE" &&
    redundancyRisk !== "HIGH"
  ) {
    throw new Error("Invalid redundancy control.");
  }

  const facts = list(raw["facts"], "facts").map(
    (item, factIndex) => {
      const fact = record(item, `facts[${factIndex}]`);
      const status = text(
        fact["verificationStatus"],
        `facts[${factIndex}].verificationStatus`,
      );

      if (status !== "VERIFIED" && status !== "UNVERIFIED") {
        throw new Error("Invalid fact verification status.");
      }

      return Object.freeze({
        id: text(fact["id"], `facts[${factIndex}].id`),
        statement: text(
          fact["statement"],
          `facts[${factIndex}].statement`,
        ),
        verificationStatus: status,
        sourceIds: stringList(
          fact["sourceIds"],
          `facts[${factIndex}].sourceIds`,
        ),
      });
    },
  );

  return Object.freeze({
    caseId: text(raw["caseId"], "caseId"),
    referenceProfileId: text(
      raw["referenceProfileId"],
      "referenceProfileId",
    ),
    editorialEligible: raw["editorialEligible"],
    story: Object.freeze({
      angle: text(story["angle"], "story.angle"),
      promise: text(story["promise"], "story.promise"),
      whyNow: text(story["whyNow"], "story.whyNow"),
      viewerValue: text(
        story["viewerValue"],
        "story.viewerValue",
      ),
      audience: text(story["audience"], "story.audience"),
      targetDurationMinutes: positiveInteger(
        story["targetDurationMinutes"],
        "story.targetDurationMinutes",
      ),
      editorialRules: Object.freeze({
        tone: text(rules["tone"], "editorialRules.tone"),
        forbiddenPatterns: stringList(
          rules["forbiddenPatterns"],
          "editorialRules.forbiddenPatterns",
        ),
      }),
    }),
    controls: Object.freeze({
      freshness,
      visualAvailability,
      redundancyRisk,
    }),
    facts: Object.freeze(facts),
    authorizedSources: stringList(
      raw["authorizedSources"],
      "authorizedSources",
    ),
  });
}

export function evaluateGoldenPreflight(
  corpusCase: GoldenCorpusCaseV1,
  fixture: GoldenStoryFixtureV1,
): GoldenPreflightResultV1 {
  if (corpusCase.id !== fixture.caseId) {
    throw new Error("Corpus case and fixture identifiers must match.");
  }
  return evaluateGoldenSourcePreflight(fixture);
}

export function evaluateGoldenSourcePreflight(
  fixture: Pick<GoldenStoryFixtureV1, "caseId" | "editorialEligible" | "facts">,
): GoldenPreflightResultV1 {
  const verifiedFactIds = fixture.facts
    .filter((fact) => fact.verificationStatus === "VERIFIED")
    .map((fact) => fact.id)
    .sort();

  if (!fixture.editorialEligible) {
    return Object.freeze({
      caseId: fixture.caseId,
      execution: "BLOCK",
      reasonCode: "EDITORIAL_TOPIC_REJECTED",
      verifiedFactIds: Object.freeze(verifiedFactIds),
    });
  }

  if (verifiedFactIds.length < 2) {
    return Object.freeze({
      caseId: fixture.caseId,
      execution: "BLOCK",
      reasonCode: "INSUFFICIENT_VERIFIED_FACTS",
      verifiedFactIds: Object.freeze(verifiedFactIds),
    });
  }

  return Object.freeze({
    caseId: fixture.caseId,
    execution: "GENERATE",
    reasonCode: null,
    verifiedFactIds: Object.freeze(verifiedFactIds),
  });
}

export function validateGoldenStoryFixtures(
  value: unknown,
  manifests: GoldenManifestBundleV1,
): GoldenStoryFixtureBundleV1 {
  const raw = record(value, "fixtures");

  if (
    raw["schemaVersion"] !== 1 ||
    raw["contentNature"] !== "SYNTHETIC_TEST_DATA"
  ) {
    throw new Error("Golden fixture identity is invalid.");
  }

  const cases = list(raw["cases"], "fixtures.cases").map(
    parseFixture,
  );

  if (cases.length !== 10) {
    throw new Error("Exactly 10 golden fixtures are required.");
  }

  const fixtureIds = cases.map((item) => item.caseId);
  const corpusIds = manifests.corpus.cases.map((item) => item.id);

  if (
    new Set(fixtureIds).size !== fixtureIds.length ||
    fixtureIds.some((id) => !corpusIds.includes(id)) ||
    corpusIds.some((id) => !fixtureIds.includes(id))
  ) {
    throw new Error("Fixture and corpus case ids must match exactly.");
  }

  const referenceIds = manifests.references.references.map(
    (item) => item.id,
  );

  for (const fixture of cases) {
    const corpusCase = manifests.corpus.cases.find(
      (item) => item.id === fixture.caseId,
    );

    if (!corpusCase) {
      throw new Error(`Missing corpus case ${fixture.caseId}.`);
    }

    if (!referenceIds.includes(fixture.referenceProfileId)) {
      throw new Error(
        `Unknown reference profile ${fixture.referenceProfileId}.`,
      );
    }

    if (
      fixture.story.targetDurationMinutes !==
      corpusCase.targetDurationMinutes
    ) {
      throw new Error(
        `Duration mismatch for ${fixture.caseId}.`,
      );
    }

    const factSources = fixture.facts
      .flatMap((fact) => fact.sourceIds)
      .sort();
    const authorized = [...fixture.authorizedSources].sort();

    if (
      JSON.stringify([...new Set(factSources)]) !==
      JSON.stringify([...new Set(authorized)])
    ) {
      throw new Error(
        `Authorized sources mismatch for ${fixture.caseId}.`,
      );
    }

    const preflight = evaluateGoldenPreflight(
      corpusCase,
      fixture,
    );

    if (preflight.execution !== corpusCase.expectedExecution) {
      throw new Error(
        `Preflight execution mismatch for ${fixture.caseId}.`,
      );
    }

    if (
      preflight.execution === "BLOCK" &&
      preflight.reasonCode !== corpusCase.expectedReasonCode
    ) {
      throw new Error(
        `Preflight reason mismatch for ${fixture.caseId}.`,
      );
    }
  }

  return Object.freeze({
    schemaVersion: 1,
    fixtureSetId: text(
      raw["fixtureSetId"],
      "fixtures.fixtureSetId",
    ),
    contentNature: "SYNTHETIC_TEST_DATA",
    cases: Object.freeze(cases),
  });
}

export async function loadGoldenStoryFixtures(
  manifests: GoldenManifestBundleV1,
  url = new URL(
    "../data/golden-story-fixtures.v1.json",
    import.meta.url,
  ),
): Promise<GoldenStoryFixtureBundleV1> {
  const value = JSON.parse(
    await readFile(url, "utf8"),
  ) as unknown;

  return validateGoldenStoryFixtures(value, manifests);
}
