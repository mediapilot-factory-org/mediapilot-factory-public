import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  computeStoryPromptInputIdentityV1,
  CreateScriptVersion,
  LLMProviderError,
  countScriptWords,
  createScriptOutputSchemaV1,
  deriveScriptOutputWordCountV1,
  parseLLMStructuredOutput,
  validateJsonAgainstSchema,
  type PersistScriptVersionInput,
  type PreparedScriptPromptContextV1,
  type ScriptVersionRepository,
} from "../../src/index.js";
import type {
  PromptJsonObject,
  ScriptVersion,
} from "@mediapilot/domain";

function isObject(value: unknown): value is PromptJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function loadObject(path: string): Promise<PromptJsonObject> {
  const value: unknown = JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
  if (!isObject(value)) throw new Error("Fixture must be an object");
  return value;
}

const inputSchema = await loadObject("../../../db/prompts/v1/schemas/script-input.v1.json");
const outputSchema = await loadObject("../../../db/prompts/v1/schemas/script-output.v1.json");
const modelPolicy = await loadObject("../../../db/prompts/v1/policies/glm-5.2-structured.v1.json");

function words(count: number): string {
  return Array.from({ length: count }, (_, index) => `mot${index + 1}`).join(" ");
}

function validOutput(): Readonly<Record<string, unknown>> {
  return {
    titleCandidate: "Titre original",
    hook: "Ouverture",
    sections: [{
      heading: "Partie factuelle",
      narration: words(898),
      factIds: ["fact-1"],
      visualIntent: "Illustration abstraite originale",
    }],
    conclusion: "Conclusion",
    metadata: { wordCount: 900, estimatedDurationSeconds: 420 },
    warnings: [],
  };
}

function outputAtBoundary(
  wordCount: number,
  estimatedDurationSeconds = 420,
): Readonly<Record<string, unknown>> {
  return {
    ...validOutput(),
    sections: [{
      ...firstSection(),
      narration: words(wordCount - 2),
    }],
    metadata: { wordCount, estimatedDurationSeconds },
  };
}

function schema(forbiddenPatterns: readonly string[] = []) {
  return createScriptOutputSchemaV1({
    outputSchema,
    modelPolicy,
    allowedFactIds: ["fact-1", "fact-2"],
    forbiddenPatterns,
  });
}

function assertValidationFailure(operation: () => unknown, code?: string): void {
  assert.throws(operation, (error: unknown) => {
    assert.ok(error instanceof LLMProviderError);
    assert.equal(error.classification, "VALIDATION");
    assert.equal(error.code, "LLM_OUTPUT_VALIDATION_FAILED");
    assert.doesNotMatch(JSON.stringify(error.details), /mot1 mot2 mot3/);
    if (code !== undefined) assert.match(JSON.stringify(error.details), new RegExp(code));
    return true;
  });
}

test("accepts exact JSON or a safe decoded object and preserves Script text", () => {
  const raw = validOutput();
  const fromObject = parseLLMStructuredOutput(schema(), raw);
  const fromJson = parseLLMStructuredOutput(schema(), JSON.stringify(raw));
  assert.deepEqual(fromJson, fromObject);
  assert.equal(fromObject.hook, "Ouverture");
  assert.equal(fromObject.sections[0]?.narration, words(898));
  assert.equal(countScriptWords([
    fromObject.hook,
    fromObject.sections[0]?.narration ?? "",
    fromObject.conclusion,
  ].join("\n\n")), 900);
});

test("rejects markdown, prefixes, suffixes, comments and primitives", () => {
  const json = JSON.stringify(validOutput());
  for (const raw of [
    `\`\`\`json\n${json}\n\`\`\``, `result: ${json}`, `${json} trailing`,
    `/* result */ ${json}`, "null", "true", "42",
  ]) assertValidationFailure(() => schema().parse(raw));
});

test("rejects unsafe prototypes, cycles and non-finite values", () => {
  const custom: Record<string, unknown> = Object.create({ inherited: true });
  Object.assign(custom, validOutput());
  assertValidationFailure(() => schema().parse(custom), "JSON_UNSAFE_VALUE");
  const cyclic: Record<string, unknown> = { ...validOutput() };
  cyclic.self = cyclic;
  assertValidationFailure(() => schema().parse(cyclic), "JSON_CYCLE");
  assertValidationFailure(
    () => schema().parse({ ...validOutput(), metadata: { wordCount: Number.NaN, estimatedDurationSeconds: 420 } }),
    "JSON_NON_FINITE_NUMBER",
  );
});

test("rejects non-JSON own properties without executing accessors", () => {
  const symbolObject = { ...validOutput() };
  Object.defineProperty(symbolObject, Symbol("hidden"), {
    value: "not-json",
    enumerable: true,
  });
  assertValidationFailure(
    () => schema().parse(symbolObject),
    "JSON_SYMBOL_PROPERTY",
  );

  const nonEnumerable = { ...validOutput() };
  Object.defineProperty(nonEnumerable, "hidden", {
    value: "not-json",
    enumerable: false,
  });
  assertValidationFailure(
    () => schema().parse(nonEnumerable),
    "JSON_NON_ENUMERABLE_PROPERTY",
  );

  let getterCalls = 0;
  const getterObject = { ...validOutput() };
  Object.defineProperty(getterObject, "hidden", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "not-json";
    },
  });
  assertValidationFailure(
    () => schema().parse(getterObject),
    "JSON_ACCESSOR_PROPERTY",
  );
  assert.equal(getterCalls, 0);

  const setterObject = { ...validOutput() };
  Object.defineProperty(setterObject, "hidden", {
    enumerable: true,
    set(_value: string) {
      throw new Error("setter must not be called");
    },
  });
  assertValidationFailure(
    () => schema().parse(setterObject),
    "JSON_ACCESSOR_PROPERTY",
  );
});

test("rejects sparse arrays and non-JSON array properties", () => {
  const sparseSections = new Array<unknown>(1);
  assertValidationFailure(
    () => schema().parse({
      ...validOutput(),
      sections: sparseSections,
    }),
    "JSON_SPARSE_ARRAY",
  );

  const extraPropertySections = [firstSection()];
  Object.defineProperty(extraPropertySections, "providerData", {
    value: "not-json",
    enumerable: true,
  });
  assertValidationFailure(
    () => schema().parse({
      ...validOutput(),
      sections: extraPropertySections,
    }),
    "JSON_ARRAY_PROPERTY",
  );

  const symbolSections = [firstSection()];
  Object.defineProperty(symbolSections, Symbol("provider"), {
    value: "not-json",
    enumerable: true,
  });
  assertValidationFailure(
    () => schema().parse({
      ...validOutput(),
      sections: symbolSections,
    }),
    "JSON_SYMBOL_PROPERTY",
  );

  for (const value of [Number.NaN, Infinity, -Infinity]) {
    assertValidationFailure(
      () => schema().parse({
        ...validOutput(),
        metadata: {
          wordCount: 900,
          estimatedDurationSeconds: value,
        },
      }),
      "JSON_NON_FINITE_NUMBER",
    );
  }
});

test("reports deterministic bounded schema issues without raw output", () => {
  const result = validateJsonAgainstSchema(
    { unexpected: "SECRET_RAW_VALUE" }, outputSchema, { maxIssues: 2 },
  );
  assert.equal(result.valid, false);
  assert.equal(result.issues.length, 2);
  assert.equal(result.issuesTruncated, true);
  assert.deepEqual(result.issues.map((issue) => issue.path), ["$.hook", "$.titleCandidate"]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET_RAW_VALUE/);
});

test("accepts optional objects whose published schema omits required", () => {
  const result = validateJsonAgainstSchema(
    {
      angle: "Angle",
      promise: "Promesse",
      whyNow: "Maintenant",
      viewerValue: "Valeur",
      approvedFacts: [{
        id: "fact-1",
        statement: "Fait vérifié",
      }],
      audience: "Audience",
      targetDurationMinutes: 7,
      editorialRules: {
        tone: "pédagogique",
      },
    },
    inputSchema,
  );

  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test("rejects missing and additional schema properties", () => {
  const { hook: _hook, ...withoutHook } = validOutput();
  assertValidationFailure(() => schema().parse(withoutHook), "SCHEMA_REQUIRED");
  assertValidationFailure(
    () => schema().parse({ ...validOutput(), providerSecret: "not-forwarded" }),
    "SCHEMA_ADDITIONAL_PROPERTY",
  );
});

function firstSection(): Readonly<Record<string, unknown>> {
  const sections = validOutput().sections;
  if (!Array.isArray(sections) || !isObject(sections[0])) throw new Error("section fixture");
  return sections[0];
}

test("rejects blank title, heading, visual intent and warnings", () => {
  const section = firstSection();
  const scenarios: readonly Readonly<{
    output: Readonly<Record<string, unknown>>;
    path: string;
  }>[] = [
    {
      output: { ...validOutput(), titleCandidate: "   " },
      path: "\\$\\.titleCandidate",
    },
    {
      output: {
        ...validOutput(),
        sections: [{ ...section, heading: "   " }],
      },
      path: "\\$\\.sections\\[0\\]\\.heading",
    },
    {
      output: {
        ...validOutput(),
        sections: [{ ...section, visualIntent: "   " }],
      },
      path: "\\$\\.sections\\[0\\]\\.visualIntent",
    },
    {
      output: { ...validOutput(), warnings: ["   "] },
      path: "\\$\\.warnings\\[0\\]",
    },
  ];

  for (const scenario of scenarios) {
    assert.throws(
      () => schema().parse(scenario.output),
      (error: unknown) => {
        assert.ok(error instanceof LLMProviderError);
        assert.equal(error.classification, "VALIDATION");
        assert.equal(error.code, "LLM_OUTPUT_VALIDATION_FAILED");
        assert.match(
          JSON.stringify(error.details),
          new RegExp(scenario.path),
        );
        assert.match(
          JSON.stringify(error.details),
          /SCRIPT_TEXT_NOT_BLANK/,
        );
        return true;
      },
    );
  }
});

test("normalizes non-validation parser errors to local validation", () => {
  assert.throws(
    () => parseLLMStructuredOutput(
      {
        name: "test-schema",
        version: 1,
        parse(): never {
          throw new LLMProviderError({
            classification: "AUTH",
            code: "PROVIDER_AUTH_FAILED",
            message: "provider-shaped local parser failure",
          });
        },
      },
      {},
    ),
    (error: unknown) => {
      assert.ok(error instanceof LLMProviderError);
      assert.equal(error.classification, "VALIDATION");
      assert.equal(error.code, "LLM_OUTPUT_VALIDATION_FAILED");
      return true;
    },
  );
});

test("rejects unknown, duplicate and absent fact references", () => {
  const base = validOutput();
  const section = firstSection();
  assertValidationFailure(
    () => schema().parse({ ...base, sections: [{ ...section, factIds: ["unknown"] }] }),
    "SCRIPT_UNKNOWN_FACT",
  );
  assertValidationFailure(
    () => schema().parse({
      ...base,
      sections: [{
        ...section,
        factIds: ["fact-1", "fact-1"],
      }],
    }),
    "SCRIPT_DUPLICATE_FACT",
  );
  assertValidationFailure(
    () => schema().parse({ ...base, sections: [{ ...section, factIds: [] }] }),
    "SCRIPT_FACT_REQUIRED",
  );
});

test("allows the same approved fact in separate sections", () => {
  const section = firstSection();
  assert.doesNotThrow(() => schema().parse({
    ...validOutput(),
    sections: [
      {
        ...section,
        narration: words(897),
        factIds: ["fact-1"],
      },
      {
        ...section,
        heading: "Rappel factuel",
        narration: "suite",
        factIds: ["fact-1"],
      },
    ],
    metadata: { wordCount: 900, estimatedDurationSeconds: 420 },
  }));
});

test("counts French Unicode words deterministically", () => {
  assert.equal(
    countScriptWords(
      "l'amour l’événement déjà-vu, café! mots   séparés\tici\nencore",
    ),
    8,
  );
  assert.equal(countScriptWords("... — \t\n"), 0);
});

test("derives only metadata.wordCount without mutating provider output", () => {
  const providerMetadata = Object.freeze({
    wordCount: 7,
    estimatedDurationSeconds: 420,
  });
  const providerOutput:
    Readonly<Record<string, unknown>> =
    Object.freeze({
      ...validOutput(),
      metadata: providerMetadata,
    });

  const candidate =
    deriveScriptOutputWordCountV1(
      providerOutput,
    );

  assert.ok(isObject(candidate));
  assert.notEqual(candidate, providerOutput);
  assert.ok(isObject(candidate.metadata));
  assert.notEqual(
    candidate.metadata,
    providerMetadata,
  );
  assert.equal(
    candidate.metadata.wordCount,
    900,
  );
  assert.equal(
    providerMetadata.wordCount,
    7,
  );
  assert.equal(
    candidate.titleCandidate,
    providerOutput["titleCandidate"],
  );
  assert.equal(
    candidate.hook,
    providerOutput["hook"],
  );
  assert.equal(
    candidate.sections,
    providerOutput["sections"],
  );
  assert.equal(
    candidate.conclusion,
    providerOutput["conclusion"],
  );
  assert.equal(
    candidate.warnings,
    providerOutput["warnings"],
  );
  assert.equal(
    candidate.metadata
      .estimatedDurationSeconds,
    providerMetadata
      .estimatedDurationSeconds,
  );

  const narratedText = [
    candidate.hook,
    ...(candidate.sections as readonly Readonly<Record<string, unknown>>[])
      .map((section) => section.narration),
    candidate.conclusion,
  ].join("\n\n");

  assert.equal(
    candidate.metadata.wordCount,
    countScriptWords(narratedText),
  );
  assert.doesNotThrow(
    () => schema().parse(candidate),
  );
});

test("preserves additional properties for canonical rejection", () => {
  const providerOutput = Object.freeze({
    ...validOutput(),
    $id: "PROVIDER_OUTPUT_ID",
    $schema: "PROVIDER_OUTPUT_SCHEMA",
    $comment: "PROVIDER_OUTPUT_COMMENT",
    metadata: Object.freeze({
      wordCount: 1,
      estimatedDurationSeconds: 420,
      providerHint:
        "PROVIDER_METADATA_HINT",
    }),
  });

  const candidate =
    deriveScriptOutputWordCountV1(
      providerOutput,
    );

  assert.ok(isObject(candidate));
  assert.equal(
    candidate["$id"],
    providerOutput["$id"],
  );
  assert.equal(
    candidate["$schema"],
    providerOutput["$schema"],
  );
  assert.equal(
    candidate["$comment"],
    providerOutput["$comment"],
  );
  assert.ok(isObject(candidate.metadata));
  assert.equal(
    candidate.metadata.providerHint,
    "PROVIDER_METADATA_HINT",
  );
  assert.equal(
    candidate.metadata.wordCount,
    900,
  );

  assertValidationFailure(
    () => schema().parse(candidate),
    "SCHEMA_ADDITIONAL_PROPERTY",
  );
});

test("does not repair missing or malformed calculation structure", () => {
  const section = firstSection();
  const {
    metadata: _metadata,
    ...withoutMetadata
  } = validOutput();
  const scenarios: readonly unknown[] = [
    withoutMetadata,
    {
      ...validOutput(),
      metadata: [],
    },
    {
      ...validOutput(),
      metadata: {
        wordCount: "900",
        estimatedDurationSeconds: 420,
      },
    },
    {
      ...validOutput(),
      sections: [null],
    },
    {
      ...validOutput(),
      sections: [{
        ...section,
        narration: 42,
      }],
    },
  ];

  for (const scenario of scenarios) {
    assert.equal(
      deriveScriptOutputWordCountV1(
        scenario,
      ),
      scenario,
    );
    assertValidationFailure(
      () => schema().parse(scenario),
    );
  }
});

test("keeps canonical word-count boundaries authoritative after derivation", () => {
  for (const wordCount of [899, 1301]) {
    const providerOutput = {
      ...outputAtBoundary(wordCount),
      metadata: {
        wordCount: 1,
        estimatedDurationSeconds: 420,
      },
    };

    const candidate =
      deriveScriptOutputWordCountV1(
        providerOutput,
      );

    assertValidationFailure(
      () => schema().parse(candidate),
      "SCRIPT_WORD_COUNT_OUT_OF_RANGE",
    );
  }
});

test("enforces exact word count, published boundaries and duration", () => {
  assertValidationFailure(
    () => schema().parse({ ...validOutput(), metadata: { wordCount: 899, estimatedDurationSeconds: 420 } }),
    "SCRIPT_WORD_COUNT_MISMATCH",
  );

  for (const wordCount of [900, 1300]) {
    assert.doesNotThrow(() => schema().parse(
      outputAtBoundary(wordCount),
    ));
  }
  for (const wordCount of [899, 1301]) {
    assertValidationFailure(
      () => schema().parse(outputAtBoundary(wordCount)),
      "SCRIPT_WORD_COUNT_OUT_OF_RANGE",
    );
  }
  for (const duration of [360, 480]) {
    assert.doesNotThrow(() => schema().parse(
      outputAtBoundary(900, duration),
    ));
  }
  for (const duration of [359, 481]) {
    assertValidationFailure(
      () => schema().parse(outputAtBoundary(900, duration)),
      "SCRIPT_DURATION_OUT_OF_RANGE",
    );
  }
});

test("accepts a 1432-word documentary without widening the published v6 or Standard contract", async () => {
  const v6Output = await loadObject("../../../db/prompts/v6/schemas/script-output.v1.json");
  const v6Policy = await loadObject("../../../db/prompts/v6/policies/openai-gpt-5.6-luna-structured.v1.json");
  const initialSchema = structuredClone(v6Output);
  const initialPolicy = structuredClone(v6Policy);
  const create = (documentary: boolean) => createScriptOutputSchemaV1({
    outputSchema: v6Output, modelPolicy: v6Policy, allowedFactIds: ["fact-1"], documentary,
  });
  const hook = "Nous allons suivre le fil de cette mission.";
  const conclusion = "Au terme de ce vol la mission lunaire réussit.";
  const fixture = (words: number, sections: number, estimatedDurationSeconds = 480) => {
    const remaining = words - countScriptWords(hook) - countScriptWords(conclusion);
    const each = Math.floor(remaining / sections);
    return {
      titleCandidate: "Apollo 11 — L’alarme 1202", hook, conclusion, warnings: [],
      sections: Array.from({ length: sections }, (_, index) => ({
        heading: `Passage ${index + 1}`,
        narration: Array(each + (index < remaining % sections ? 1 : 0) - 1).fill("vol").concat(String(index + 1)).join(" "),
        factIds: ["fact-1"], visualIntent: "Animer la trajectoire.",
      })),
      metadata: { wordCount: words, estimatedDurationSeconds },
    };
  };

  const documentary = create(true);
  assert.equal(documentary.parse(fixture(1432, 90)).metadata.wordCount, 1432);
  assert.equal(documentary.parse(fixture(1600, 100, 720)).sections.length, 100);
  assertValidationFailure(() => documentary.parse(fixture(1601, 100)), "SCRIPT_WORD_COUNT_OUT_OF_RANGE");
  assertValidationFailure(() => documentary.parse(fixture(1432, 101)), "SCHEMA_MAX_ITEMS");
  for (const duration of [479, 721]) {
    assertValidationFailure(() => documentary.parse(fixture(1432, 90, duration)), "SCRIPT_DURATION_OUT_OF_RANGE");
  }
  assertValidationFailure(() => create(false).parse(fixture(1432, 80)), "SCRIPT_WORD_COUNT_OUT_OF_RANGE");
  assertValidationFailure(() => create(false).parse(fixture(1300, 81)), "SCHEMA_MAX_ITEMS");
  assert.deepEqual(v6Output, initialSchema);
  assert.deepEqual(v6Policy, initialPolicy);
});

test("applies forbidden patterns literally to all persisted Script text", () => {
  assertValidationFailure(
    () => schema(["TITRE ORIGINAL"]).parse(validOutput()),
    "SCRIPT_FORBIDDEN_PATTERN",
  );
  assertValidationFailure(
    () => schema(["mot42"]).parse(validOutput()),
    "SCRIPT_FORBIDDEN_PATTERN",
  );

  const section = firstSection();
  for (const output of [
    {
      ...validOutput(),
      sections: [{ ...section, heading: "motif exclu" }],
    },
    {
      ...validOutput(),
      sections: [{ ...section, visualIntent: "motif exclu" }],
    },
    {
      ...validOutput(),
      warnings: ["motif exclu"],
    },
  ]) {
    assertValidationFailure(
      () => schema(["MOTIF EXCLU"]).parse(output),
      "SCRIPT_FORBIDDEN_PATTERN",
    );
  }

  assertValidationFailure(
    () => schema([".*+?[]()"]).parse({
      ...validOutput(),
      titleCandidate: "Titre .*+?[]() littéral",
    }),
    "SCRIPT_FORBIDDEN_PATTERN",
  );
  assert.doesNotThrow(() => schema(["titre.*"]).parse(validOutput()));
});

class CapturingRepository implements ScriptVersionRepository {
  public input: PersistScriptVersionInput | null = null;
  public async persist(input: PersistScriptVersionInput): Promise<ScriptVersion> {
    this.input = input;
    return {
      ...input,
      versionNumber: 1,
      approvedBy: null,
      approvedAt: null,
      createdAt: new Date("2026-07-22T00:00:00.000Z"),
      units: input.units.map((unit) => ({ ...unit, scriptVersionId: input.id })),
    };
  }
}

function preparedContext(
  forbiddenPatterns: readonly string[] = [],
): PreparedScriptPromptContextV1 {
  const facts = Object.freeze([
    Object.freeze({
      id: "fact-1",
      statement: "Fait",
      sourceIds: Object.freeze(["source-1"]),
    }),
  ]);
  const editorialRules = forbiddenPatterns.length === 0
    ? undefined
    : Object.freeze({
        forbiddenPatterns: Object.freeze([...forbiddenPatterns]),
      });
  const snapshot = Object.freeze({
    version: 1 as const,
    workspaceId: "workspace-1",
    story: Object.freeze({
      id: "story-1",
      channelProfileId: "profile-1",
      angle: "Angle",
      promise: "Promesse",
      whyNow: "Maintenant",
      viewerValue: "Valeur",
      editorialOpportunityRef: null,
      differentiationStatement: null,
      audience: "Audience",
      version: 2,
      factsVersion: 3,
    }),
    channelProfile: Object.freeze({
      id: "profile-1",
      language: "fr-FR",
      version: 1,
    }),
    facts,
    authorizedSources: Object.freeze(["source-1"]),
  });
  const payload = Object.freeze({
    angle: "Angle",
    promise: "Promesse",
    whyNow: "Maintenant",
    viewerValue: "Valeur",
    approvedFacts: Object.freeze([
      Object.freeze({ id: "fact-1", statement: "Fait" }),
    ]),
    audience: "Audience",
    targetDurationMinutes: 7,
    ...(editorialRules === undefined ? {} : { editorialRules }),
  });
  const identity = computeStoryPromptInputIdentityV1({
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-1",
    systemInstruction: "Instruction",
    developerInstruction: null,
  });

  return Object.freeze({
    version: 1,
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-1",
    systemInstruction: "Instruction",
    developerInstruction: null,
    userInstruction: identity.userInstruction,
    inputHash: identity.inputHash,
    outputSchema,
    modelPolicy,
    language: "fr-FR",
    facts,
    targetDurationMinutes: 7,
    maxTokens: 8000,
    estimatedTokens: 100,
    storyVersion: 2,
    factsVersion: 3,
  });
}

test("creates REVIEW units, canonical fact map and exact proportional durations", async () => {
  const repository = new CapturingRepository();
  const result = await new CreateScriptVersion(repository).execute({
    context: preparedContext(["motif interdit"]),
    rawOutput: validOutput(),
    formatKey: "  youtube-long  ",
  });
  assert.equal(result.status, "REVIEW");
  assert.equal(result.providerRunId, null);
  assert.deepEqual(result.units.map((unit) => unit.unitType), ["HOOK", "FACT", "OUTRO"]);
  assert.equal(result.scriptText, result.units.map((unit) => unit.text).join("\n\n"));
  assert.equal(result.units.reduce((total, unit) => total + unit.estimatedDurationMs, 0), 420_000);
  assert.deepEqual(result.factMap.units, [
    { position: 1, factIds: [] },
    { position: 2, factIds: ["fact-1"] },
    { position: 3, factIds: [] },
  ]);
  assert.ok(repository.input);
  assert.deepEqual(
    repository.input.promptContext.payload.editorialRules
      ?.forbiddenPatterns,
    ["motif interdit"],
  );
  assert.equal(repository.input.formatKey, "youtube-long");
});

test("rejects a forged prepared context before output validation", async () => {
  const context = preparedContext(["motif interdit"]);
  const forged = {
    ...context,
    payload: {
      ...context.payload,
      editorialRules: {
        forbiddenPatterns: [],
      },
    },
  } as PreparedScriptPromptContextV1;

  await assert.rejects(
    new CreateScriptVersion(new CapturingRepository()).execute({
      context: forged,
      rawOutput: validOutput(),
      formatKey: "youtube-long",
    }),
    /context identity is invalid/,
  );
});

test("creates FACT and EXPLANATION units without inventing unit types", async () => {
  const repository = new CapturingRepository();
  const section = firstSection();
  const result = await new CreateScriptVersion(repository).execute({
    context: preparedContext(),
    rawOutput: {
      ...validOutput(),
      sections: [
        {
          ...section,
          narration: words(897),
          factIds: ["fact-1"],
        },
        {
          ...section,
          heading: "Analyse",
          narration: "analyse",
          factIds: [],
        },
      ],
      metadata: { wordCount: 900, estimatedDurationSeconds: 420 },
    },
    formatKey: "youtube-long",
  });

  assert.deepEqual(
    result.units.map((unit) => unit.unitType),
    ["HOOK", "FACT", "EXPLANATION", "OUTRO"],
  );
});

test("derives identical Script and unit identities from identical input", async () => {
  const first = await new CreateScriptVersion(
    new CapturingRepository(),
  ).execute({
    context: preparedContext(),
    rawOutput: validOutput(),
    formatKey: "youtube-long",
  });
  const second = await new CreateScriptVersion(
    new CapturingRepository(),
  ).execute({
    context: preparedContext(),
    rawOutput: validOutput(),
    formatKey: "youtube-long",
  });

  assert.deepEqual(second, first);
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(
    second.units.map((unit) => unit.id),
    first.units.map((unit) => unit.id),
  );
});

test("changes deterministic identities when validated output changes", async () => {
  const first = await new CreateScriptVersion(
    new CapturingRepository(),
  ).execute({
    context: preparedContext(),
    rawOutput: validOutput(),
    formatKey: "youtube-long",
  });
  const second = await new CreateScriptVersion(
    new CapturingRepository(),
  ).execute({
    context: preparedContext(),
    rawOutput: {
      ...validOutput(),
      titleCandidate: "Autre titre original",
    },
    formatKey: "youtube-long",
  });

  assert.notEqual(second.outputHash, first.outputHash);
  assert.notEqual(second.id, first.id);
  assert.notDeepEqual(
    second.units.map((unit) => unit.id),
    first.units.map((unit) => unit.id),
  );
});

test("unit position contributes to deterministic unit identity", async () => {
  const section = firstSection();
  const result = await new CreateScriptVersion(
    new CapturingRepository(),
  ).execute({
    context: preparedContext(),
    rawOutput: {
      ...validOutput(),
      sections: [
        {
          ...section,
          narration: words(896),
          factIds: ["fact-1"],
        },
        {
          ...section,
          heading: "Analyse A",
          narration: "analyse",
          factIds: [],
        },
        {
          ...section,
          heading: "Analyse B",
          narration: "transition",
          factIds: [],
        },
      ],
      metadata: { wordCount: 900, estimatedDurationSeconds: 420 },
    },
    formatKey: "youtube-long",
  });
  const explanations = result.units.filter(
    (unit) => unit.unitType === "EXPLANATION",
  );

  assert.equal(explanations.length, 2);
  assert.notEqual(explanations[0]?.position, explanations[1]?.position);
  assert.notEqual(explanations[0]?.id, explanations[1]?.id);
});
