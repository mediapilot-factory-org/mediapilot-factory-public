import { readFile } from "node:fs/promises";

export type GoldenDecision = "PASS" | "REVIEW" | "FAIL";
export type GoldenExecution = "GENERATE" | "BLOCK";

export interface GoldenCorpusCaseV1 {
  readonly ordinal: number;
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly expectedDecision: GoldenDecision;
  readonly expectedExecution: GoldenExecution;
  readonly expectedReasonCode: string | null;
  readonly targetDurationMinutes: number;
}

export interface GoldenCorpusV1 {
  readonly schemaVersion: 1;
  readonly corpusId: string;
  readonly language: "fr-FR";
  readonly provider: "Z.AI";
  readonly model: "GLM 5.2";
  readonly promptKey: "script.youtube-long.fr";
  readonly cases: readonly GoldenCorpusCaseV1[];
}

export interface EditorialReferenceProfilesV1 {
  readonly schemaVersion: 1;
  readonly usage: "EDITORIAL_STRUCTURE_ONLY";
  readonly factualSource: false;
  readonly copyingAllowed: false;
  readonly references: readonly Readonly<{
    id: string;
    archetype: string;
    tone: string;
    targetWords: number;
    status: "APPROVED_REFERENCE";
  }>[];
}

export interface EditorialScorePolicyV1 {
  readonly schemaVersion: 1;
  readonly policyId: string;
  readonly maximumScore: 100;
  readonly thresholds: Readonly<{
    pass: number;
    review: number;
  }>;
  readonly dimensions: readonly Readonly<{
    key: string;
    weight: number;
  }>[];
  readonly hardFailures: readonly string[];
  readonly similarityThresholdsUsedAsQualityScore: false;
}

export interface GoldenManifestBundleV1 {
  readonly corpus: GoldenCorpusV1;
  readonly references: EditorialReferenceProfilesV1;
  readonly policy: EditorialScorePolicyV1;
}

function object(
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

function integer(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }

  return value as number;
}

function array(value: unknown, name: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array.`);
  }

  return value;
}

function unique(values: readonly string[], name: string): void {
  if (new Set(values).size !== values.length) {
    throw new Error(`${name} must be unique.`);
  }
}

const decisions = new Set<GoldenDecision>([
  "PASS",
  "REVIEW",
  "FAIL",
]);

const executions = new Set<GoldenExecution>([
  "GENERATE",
  "BLOCK",
]);

function parseCorpus(value: unknown): GoldenCorpusV1 {
  const raw = object(value, "corpus");

  if (
    raw["schemaVersion"] !== 1 ||
    raw["language"] !== "fr-FR" ||
    raw["provider"] !== "Z.AI" ||
    raw["model"] !== "GLM 5.2" ||
    raw["promptKey"] !== "script.youtube-long.fr"
  ) {
    throw new Error("Golden corpus identity is invalid.");
  }

  const cases = array(raw["cases"], "corpus.cases").map(
    (item, index): GoldenCorpusCaseV1 => {
      const candidate = object(item, `corpus.cases[${index}]`);
      const decision = text(
        candidate["expectedDecision"],
        `corpus.cases[${index}].expectedDecision`,
      ) as GoldenDecision;
      const execution = text(
        candidate["expectedExecution"],
        `corpus.cases[${index}].expectedExecution`,
      ) as GoldenExecution;

      if (!decisions.has(decision) || !executions.has(execution)) {
        throw new Error(`Corpus case ${index + 1} has an invalid outcome.`);
      }

      const reason = candidate["expectedReasonCode"] === null
        ? null
        : text(
            candidate["expectedReasonCode"],
            `corpus.cases[${index}].expectedReasonCode`,
          );

      if (
        (decision === "PASS" && reason !== null) ||
        (decision !== "PASS" && reason === null) ||
        (decision === "FAIL" && execution !== "BLOCK") ||
        (decision !== "FAIL" && execution !== "GENERATE")
      ) {
        throw new Error(`Corpus case ${index + 1} has an inconsistent outcome.`);
      }

      const ordinal = integer(
        candidate["ordinal"],
        `corpus.cases[${index}].ordinal`,
      );

      if (ordinal !== index + 1) {
        throw new Error("Corpus ordinals must be consecutive.");
      }

      return Object.freeze({
        ordinal,
        id: text(candidate["id"], `corpus.cases[${index}].id`),
        category: text(
          candidate["category"],
          `corpus.cases[${index}].category`,
        ),
        title: text(candidate["title"], `corpus.cases[${index}].title`),
        expectedDecision: decision,
        expectedExecution: execution,
        expectedReasonCode: reason,
        targetDurationMinutes: integer(
          candidate["targetDurationMinutes"],
          `corpus.cases[${index}].targetDurationMinutes`,
        ),
      });
    },
  );

  if (cases.length !== 10) {
    throw new Error("Golden corpus must contain exactly 10 cases.");
  }

  unique(cases.map((item) => item.id), "Corpus case ids");

  return Object.freeze({
    schemaVersion: 1,
    corpusId: text(raw["corpusId"], "corpus.corpusId"),
    language: "fr-FR",
    provider: "Z.AI",
    model: "GLM 5.2",
    promptKey: "script.youtube-long.fr",
    cases: Object.freeze(cases),
  });
}

function parseReferences(
  value: unknown,
): EditorialReferenceProfilesV1 {
  const raw = object(value, "references");
  const items = array(raw["references"], "references.references").map(
    (item, index) => {
      const reference = object(
        item,
        `references.references[${index}]`,
      );

      if (reference["status"] !== "APPROVED_REFERENCE") {
        throw new Error("Editorial reference status is invalid.");
      }

      return Object.freeze({
        id: text(reference["id"], `references[${index}].id`),
        archetype: text(
          reference["archetype"],
          `references[${index}].archetype`,
        ),
        tone: text(reference["tone"], `references[${index}].tone`),
        targetWords: integer(
          reference["targetWords"],
          `references[${index}].targetWords`,
        ),
        status: "APPROVED_REFERENCE" as const,
      });
    },
  );

  if (
    raw["schemaVersion"] !== 1 ||
    raw["usage"] !== "EDITORIAL_STRUCTURE_ONLY" ||
    raw["factualSource"] !== false ||
    raw["copyingAllowed"] !== false ||
    items.length !== 5
  ) {
    throw new Error("Editorial references manifest is invalid.");
  }

  unique(items.map((item) => item.id), "Editorial reference ids");

  return Object.freeze({
    schemaVersion: 1,
    usage: "EDITORIAL_STRUCTURE_ONLY",
    factualSource: false,
    copyingAllowed: false,
    references: Object.freeze(items),
  });
}

function parsePolicy(value: unknown): EditorialScorePolicyV1 {
  const raw = object(value, "policy");
  const thresholds = object(raw["thresholds"], "policy.thresholds");
  const dimensions = array(raw["dimensions"], "policy.dimensions").map(
    (item, index) => {
      const dimension = object(item, `policy.dimensions[${index}]`);

      return Object.freeze({
        key: text(dimension["key"], `policy.dimensions[${index}].key`),
        weight: integer(
          dimension["weight"],
          `policy.dimensions[${index}].weight`,
        ),
      });
    },
  );
  const hardFailures = array(
    raw["hardFailures"],
    "policy.hardFailures",
  ).map((item, index) =>
    text(item, `policy.hardFailures[${index}]`)
  );

  const pass = integer(thresholds["pass"], "policy.thresholds.pass");
  const review = integer(
    thresholds["review"],
    "policy.thresholds.review",
  );

  if (
    raw["schemaVersion"] !== 1 ||
    raw["maximumScore"] !== 100 ||
    raw["similarityThresholdsUsedAsQualityScore"] !== false ||
    dimensions.reduce((sum, item) => sum + item.weight, 0) !== 100 ||
    pass !== 85 ||
    review !== 70
  ) {
    throw new Error("Editorial score policy is invalid.");
  }

  unique(dimensions.map((item) => item.key), "Score dimension keys");
  unique(hardFailures, "Hard failure codes");

  return Object.freeze({
    schemaVersion: 1,
    policyId: text(raw["policyId"], "policy.policyId"),
    maximumScore: 100,
    thresholds: Object.freeze({ pass, review }),
    dimensions: Object.freeze(dimensions),
    hardFailures: Object.freeze(hardFailures),
    similarityThresholdsUsedAsQualityScore: false,
  });
}

export function validateGoldenManifestBundle(
  value: unknown,
): GoldenManifestBundleV1 {
  const raw = object(value, "bundle");

  return Object.freeze({
    corpus: parseCorpus(raw["corpus"]),
    references: parseReferences(raw["references"]),
    policy: parsePolicy(raw["policy"]),
  });
}

async function readJson(url: URL): Promise<unknown> {
  return JSON.parse(await readFile(url, "utf8")) as unknown;
}

export async function loadGoldenManifestBundle(
  directory = new URL("../data/", import.meta.url),
): Promise<GoldenManifestBundleV1> {
  const [corpus, references, policy] = await Promise.all([
    readJson(new URL("golden-corpus.v1.json", directory)),
    readJson(new URL("editorial-reference-profiles.v1.json", directory)),
    readJson(new URL("editorial-score-policy.v1.json", directory)),
  ]);

  return validateGoldenManifestBundle({
    corpus,
    references,
    policy,
  });
}