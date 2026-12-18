import { createHash } from "node:crypto";

import type {
  PromptJsonObject,
  PromptJsonValue,
  ScriptOutputSectionV1,
  ScriptOutputV1,
} from "@mediapilot/domain";

import type {
  LLMStructuredOutputSchema,
} from "../llm/llm-provider.js";
import { LLMProviderError } from "../llm/llm-provider-error.js";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { documentaryScriptDurationSeconds } from "../story/story-prompt-context.js";
import { scriptEditorialCoherenceIssuesV1 } from "./script-editorial-coherence-v1.js";
import {
  validateJsonAgainstSchema,
  type JsonSchemaValidationIssue,
} from "../validation/json-schema-validator.js";

export const scriptOutputSchemaV1Id =
  "mediapilot://prompts/script/output/v1";

function normalizeSecuritySearchText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{Cf}\u00ad]/gu, "")
    .replace(/[\p{Z}\s]+/gu, " ")
    .trim()
    .toLocaleLowerCase("fr-FR");
}

function extractProtectedInstructionFragmentsV1(
  instructions: readonly (string | null | undefined)[],
): readonly string[] {
  const fragments = new Set<string>();

  for (const instruction of instructions) {
    if (
      instruction === null ||
      instruction === undefined
    ) {
      continue;
    }

    if (typeof instruction !== "string") {
      throw new Error(
        "Protected Script instructions must be strings",
      );
    }

    const opaqueCandidates =
      instruction
        .normalize("NFKC")
        .match(/[\p{L}\p{N}_:./+=-]{16,}/gu) ?? [];

    for (const candidate of opaqueCandidates) {
      const normalizedCandidate =
        normalizeSecuritySearchText(candidate);
      const hasLetter = /\p{L}/u.test(candidate);
      const hasDigit = /\p{N}/u.test(candidate);
      const hasSeparator = /[_:./+=-]/u.test(candidate);
      const isUppercaseMarker =
        hasLetter &&
        candidate.toUpperCase() === candidate;

      if (
        (
          isUppercaseMarker &&
          hasSeparator
        ) ||
        (
          hasLetter &&
          hasDigit &&
          (
            hasSeparator ||
            candidate.length >= 24
          )
        )
      ) {
        fragments.add(normalizedCandidate);
      }
    }

    for (const rawLine of instruction.split(/\r?\n/u)) {
      const normalizedLine =
        normalizeSecuritySearchText(
          rawLine.replace(/^[-#*\s]+/u, ""),
        );

      if (
        normalizedLine.length >= 40 &&
        countScriptWords(normalizedLine) >= 5
      ) {
        fragments.add(normalizedLine);
      }
    }
  }

  return Object.freeze([...fragments].sort());
}

export interface ScriptOutputValidationPolicyV1 {
  readonly minimumWords: number;
  readonly maximumWords: number;
  readonly minimumDurationSeconds: number;
  readonly maximumDurationSeconds: number;
  readonly forbiddenPatterns: readonly string[];
}

export interface ScriptOutputValidationContextV1 {
  readonly version: 1;
  readonly forbiddenPatterns: readonly string[];
  readonly fingerprint: string;
}

export function createScriptOutputValidationContextV1(
  forbiddenPatterns: readonly string[] | undefined,
  trustedInstructions:
    readonly (string | null | undefined)[] = [],
): ScriptOutputValidationContextV1 {
  const rawPatterns: readonly unknown[] = forbiddenPatterns ?? [];

  if (
    !Array.isArray(rawPatterns) ||
    rawPatterns.some(
      (pattern) =>
        typeof pattern !== "string" ||
        pattern.trim() === "",
    )
  ) {
    throw new Error(
      "Script validation context contains invalid forbidden patterns",
    );
  }

  const normalizedPatterns = Object.freeze(
    rawPatterns.map((pattern) => {
      if (typeof pattern !== "string") {
        throw new Error(
          "Script validation context contains a non-string pattern",
        );
      }

      return pattern.trim();
    }),
  );
  const protectedFragments =
    extractProtectedInstructionFragmentsV1(
      trustedInstructions,
    );
  const combinedPatterns = Object.freeze([
    ...new Set([
      ...normalizedPatterns,
      ...protectedFragments,
    ]),
  ].sort());

  const canonical = Object.freeze({
    version: 1 as const,
    forbiddenPatterns: combinedPatterns,
  });
  const fingerprint = createHash("sha256")
    .update(canonicalizeJsonValue(canonical), "utf8")
    .digest("hex");

  return Object.freeze({
    ...canonical,
    fingerprint,
  });
}

export function assertScriptOutputValidationContextV1(
  value: unknown,
): ScriptOutputValidationContextV1 {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new Error("Script validation context must be an object");
  }

  const candidate = value as Readonly<{
    version?: unknown;
    forbiddenPatterns?: unknown;
    fingerprint?: unknown;
  }>;

  if (
    candidate.version !== 1 ||
    !Array.isArray(candidate.forbiddenPatterns) ||
    !candidate.forbiddenPatterns.every(
      (pattern: unknown) => typeof pattern === "string",
    ) ||
    typeof candidate.fingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(candidate.fingerprint)
  ) {
    throw new Error("Script validation context is malformed");
  }

  const expected = createScriptOutputValidationContextV1(
    candidate.forbiddenPatterns,
  );

  if (candidate.fingerprint !== expected.fingerprint) {
    throw new Error("Script validation context fingerprint is invalid");
  }

  return expected;
}

export interface CreateScriptOutputSchemaV1Input {
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
  readonly allowedFactIds: readonly string[];
  readonly forbiddenPatterns?: readonly string[];
  readonly documentary?: boolean;
}

function isJsonObject(
  value: unknown,
): value is PromptJsonObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function objectField(
  object: PromptJsonObject,
  key: string,
): PromptJsonObject {
  const value = object[key];
  if (!isJsonObject(value)) {
    throw new Error(`Validated field ${key} must be an object`);
  }
  return value;
}

function stringField(
  object: PromptJsonObject,
  key: string,
): string {
  const value = object[key];
  if (typeof value !== "string") {
    throw new Error(`Validated field ${key} must be a string`);
  }
  return value;
}

function integerField(
  object: PromptJsonObject,
  key: string,
): number {
  const value = object[key];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`Validated field ${key} must be an integer`);
  }
  return value;
}

function stringArrayField(
  object: PromptJsonObject,
  key: string,
): readonly string[] {
  const value = object[key];
  if (!Array.isArray(value)) {
    throw new Error(`Validated field ${key} must be an array`);
  }

  const strings: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error(`Validated field ${key} must contain strings`);
    }
    strings.push(item);
  }
  return Object.freeze(strings);
}

function parsePolicy(
  modelPolicy: PromptJsonObject,
  forbiddenPatterns: readonly string[] | undefined,
  documentary: boolean,
): ScriptOutputValidationPolicyV1 {
  const target = objectField(modelPolicy, "scriptTargetWords");
  const minimumWords = integerField(target, "minimum");
  const maximumWords = integerField(target, "maximum");
  const patterns = forbiddenPatterns ?? [];

  if (
    minimumWords < 1 ||
    maximumWords < minimumWords ||
    patterns.some((pattern) => pattern.trim() === "")
  ) {
    throw new Error("Published Script model policy is invalid");
  }

  return Object.freeze({
    minimumWords,
    maximumWords,
    minimumDurationSeconds: documentary ? documentaryScriptDurationSeconds.minimum : 360,
    maximumDurationSeconds: documentary ? documentaryScriptDurationSeconds.maximum : 480,
    forbiddenPatterns: Object.freeze([...patterns]),
  });
}

export function countScriptWords(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function countNarratedScriptWordsV1(
  hook: string,
  sectionNarrations: readonly string[],
  conclusion: string,
): number {
  return countScriptWords([
    hook,
    ...sectionNarrations,
    conclusion,
  ].join("\n\n"));
}

function ownDataValue(
  object: object,
  key: PropertyKey,
): unknown | undefined {
  const descriptor =
    Object.getOwnPropertyDescriptor(
      object,
      key,
    );

  if (
    descriptor === undefined ||
    !("value" in descriptor)
  ) {
    return undefined;
  }

  return descriptor.value;
}

function isPlainRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const prototype =
    Object.getPrototypeOf(value);

  return (
    prototype === Object.prototype ||
    prototype === null
  );
}

function copyWithDataValue(
  object: Readonly<Record<string, unknown>>,
  key: string,
  value: unknown,
): Readonly<Record<string, unknown>> {
  const descriptors =
    Object.getOwnPropertyDescriptors(object);

  const descriptor =
    Object.getOwnPropertyDescriptor(
      object,
      key,
    );

  if (
    descriptor === undefined ||
    !("value" in descriptor)
  ) {
    return object;
  }

  descriptors[key] = {
    ...descriptor,
    value,
  };

  return Object.create(
    Object.getPrototypeOf(object),
    descriptors,
  ) as Readonly<Record<string, unknown>>;
}

export function deriveScriptOutputWordCountV1(
  value: unknown,
): unknown {
  try {
    if (!isPlainRecord(value)) {
      return value;
    }

    const hook =
      ownDataValue(value, "hook");
    const sections =
      ownDataValue(value, "sections");
    const conclusion =
      ownDataValue(value, "conclusion");
    const metadata =
      ownDataValue(value, "metadata");

    if (
      typeof hook !== "string" ||
      !Array.isArray(sections) ||
      typeof conclusion !== "string" ||
      !isPlainRecord(metadata)
    ) {
      return value;
    }

    const declaredWordCount =
      ownDataValue(
        metadata,
        "wordCount",
      );

    if (
      typeof declaredWordCount !== "number" ||
      !Number.isInteger(declaredWordCount)
    ) {
      return value;
    }

    const sectionNarrations: string[] = [];

    for (
      let index = 0;
      index < sections.length;
      index += 1
    ) {
      const section =
        ownDataValue(
          sections,
          String(index),
        );

      if (!isPlainRecord(section)) {
        return value;
      }

      const narration =
        ownDataValue(
          section,
          "narration",
        );

      if (typeof narration !== "string") {
        return value;
      }

      sectionNarrations.push(narration);
    }

    const wordCount =
      countNarratedScriptWordsV1(
        hook,
        sectionNarrations,
        conclusion,
      );

    const derivedMetadata =
      copyWithDataValue(
        metadata,
        "wordCount",
        wordCount,
      );

    return copyWithDataValue(
      value,
      "metadata",
      derivedMetadata,
    );
  }
  catch {
    return value;
  }
}

function validationError(
  issues: readonly JsonSchemaValidationIssue[],
  issuesTruncated: boolean,
): never {
  throw new LLMProviderError({
    classification: "VALIDATION",
    code: "LLM_OUTPUT_VALIDATION_FAILED",
    message: "The LLM output did not satisfy the published Script output contract.",
    details: {
      schemaId: scriptOutputSchemaV1Id,
      issues: issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message,
      })),
      issuesTruncated,
    },
  });
}

function mapScriptOutput(value: PromptJsonValue): ScriptOutputV1 {
  if (!isJsonObject(value)) {
    throw new Error("Validated Script output must be an object");
  }

  const rawSections = value.sections;
  if (!Array.isArray(rawSections)) {
    throw new Error("Validated sections must be an array");
  }

  const sections: ScriptOutputSectionV1[] = rawSections.map((rawSection) => {
    if (!isJsonObject(rawSection)) {
      throw new Error("Validated section must be an object");
    }
    return Object.freeze({
      heading: stringField(rawSection, "heading"),
      narration: stringField(rawSection, "narration"),
      factIds: stringArrayField(rawSection, "factIds"),
      visualIntent: stringField(rawSection, "visualIntent"),
    });
  });
  const metadata = objectField(value, "metadata");

  return Object.freeze({
    titleCandidate: stringField(value, "titleCandidate"),
    hook: stringField(value, "hook"),
    sections: Object.freeze(sections),
    conclusion: stringField(value, "conclusion"),
    metadata: Object.freeze({
      wordCount: integerField(metadata, "wordCount"),
      estimatedDurationSeconds: integerField(
        metadata,
        "estimatedDurationSeconds",
      ),
    }),
    warnings: stringArrayField(value, "warnings"),
  });
}

function semanticIssues(
  output: ScriptOutputV1,
  allowedFactIds: ReadonlySet<string>,
  policy: ScriptOutputValidationPolicyV1,
): readonly JsonSchemaValidationIssue[] {
  const issues: JsonSchemaValidationIssue[] = [];
  const referenced = new Set<string>();

  const requiredTextFields: readonly (readonly [string, string])[] = [
    ["$.titleCandidate", output.titleCandidate],
    ...output.sections.flatMap(
      (section, index): readonly (readonly [string, string])[] => [
        [`$.sections[${index}].heading`, section.heading],
        [`$.sections[${index}].visualIntent`, section.visualIntent],
      ],
    ),
    ...output.warnings.map(
      (warning, index): readonly [string, string] => [
        `$.warnings[${index}]`,
        warning,
      ],
    ),
  ];

  requiredTextFields.forEach(([path, text]) => {
    if (text.trim() === "") {
      issues.push({
        path,
        code: "SCRIPT_TEXT_NOT_BLANK",
        message: "Script text fields must not be blank.",
      });
    }
  });

  output.sections.forEach((section, sectionIndex) => {
    const sectionFactIds = new Set<string>();

    section.factIds.forEach((factId, factIndex) => {
      const path = `$.sections[${sectionIndex}].factIds[${factIndex}]`;
      if (!allowedFactIds.has(factId)) {
        issues.push({ path, code: "SCRIPT_UNKNOWN_FACT", message: "The fact identifier is not an approved fact." });
      } else if (sectionFactIds.has(factId)) {
        issues.push({ path, code: "SCRIPT_DUPLICATE_FACT", message: "An approved fact may be referenced only once in a section." });
      }
      sectionFactIds.add(factId);
      referenced.add(factId);
    });
  });

  if (referenced.size === 0) {
    issues.push({ path: "$.sections", code: "SCRIPT_FACT_REQUIRED", message: "The Script must reference at least one approved fact." });
  }

  const wordCount =
    countNarratedScriptWordsV1(
      output.hook,
      output.sections.map(
        (section) =>
          section.narration,
      ),
      output.conclusion,
    );

  [
    ["$.hook", output.hook],
    ...output.sections.map(
      (section, index): readonly [string, string] => [
        `$.sections[${index}].narration`,
        section.narration,
      ],
    ),
    ["$.conclusion", output.conclusion],
  ].forEach(([path, text]) => {
    if (countScriptWords(text) === 0) {
      issues.push({ path, code: "SCRIPT_UNIT_WORDS_REQUIRED", message: "Narrated text must contain at least one word." });
    }
  });

  if (output.metadata.wordCount !== wordCount) {
    issues.push({ path: "$.metadata.wordCount", code: "SCRIPT_WORD_COUNT_MISMATCH", message: "The declared word count does not match narrated text." });
  }
  if (wordCount < policy.minimumWords || wordCount > policy.maximumWords) {
    issues.push({ path: "$.metadata.wordCount", code: "SCRIPT_WORD_COUNT_OUT_OF_RANGE", message: "The Script word count is outside the published policy range." });
  }
  if (
    output.metadata.estimatedDurationSeconds < policy.minimumDurationSeconds ||
    output.metadata.estimatedDurationSeconds > policy.maximumDurationSeconds
  ) {
    issues.push({ path: "$.metadata.estimatedDurationSeconds", code: "SCRIPT_DURATION_OUT_OF_RANGE",
      message: `The estimated duration must be between ${policy.minimumDurationSeconds} and ${policy.maximumDurationSeconds} seconds.` });
  }

  const searchable = normalizeSecuritySearchText([
    output.titleCandidate,
    output.hook,
    ...output.sections.flatMap((section) => [
      section.heading,
      section.narration,
      section.visualIntent,
    ]),
    output.conclusion,
    ...output.warnings,
  ].join("\n"));

  policy.forbiddenPatterns.forEach((pattern, index) => {
    const normalizedPattern =
      normalizeSecuritySearchText(pattern);

    if (
      normalizedPattern !== "" &&
      searchable.includes(normalizedPattern)
    ) {
      issues.push({
        path: "$",
        code: "SCRIPT_FORBIDDEN_PATTERN",
        message:
          `Forbidden editorial pattern ${index + 1} is present.`,
      });
    }
  });

  issues.push(
    ...scriptEditorialCoherenceIssuesV1(output, allowedFactIds),
  );

  return Object.freeze(issues.map((issue) => Object.freeze(issue)));
}

export function createScriptOutputSchemaV1(
  input: CreateScriptOutputSchemaV1Input,
): LLMStructuredOutputSchema<ScriptOutputV1> {
  if (input.outputSchema["$id"] !== scriptOutputSchemaV1Id) {
    throw new Error("A published Script output schema v1 is required");
  }

  const publishedPolicy = parsePolicy(input.modelPolicy, input.forbiddenPatterns, input.documentary === true);
  // DOCUMENTARY_LAUNCH already binds this parser to a frozen template. Extend only the
  // legacy 1300-word, 80-section pair and leave the published PromptVersion untouched.
  const properties = input.documentary === true && publishedPolicy.maximumWords === 1300
    ? objectField(input.outputSchema, "properties")
    : undefined;
  const sections = properties === undefined ? undefined : objectField(properties, "sections");
  const extended = sections?.["maxItems"] === 80;
  const policy = extended ? { ...publishedPolicy, maximumWords: 1600 } : publishedPolicy;
  const outputSchema = extended
    ? { ...input.outputSchema, properties: { ...properties, sections: { ...sections, maxItems: 100 } } }
    : input.outputSchema;
  const allowedFactIds = new Set(input.allowedFactIds);

  if (
    allowedFactIds.size === 0 ||
    allowedFactIds.size !== input.allowedFactIds.length ||
    input.allowedFactIds.some((id) => id.trim() === "")
  ) {
    throw new Error("Allowed fact identifiers must be non-empty and unique");
  }

  return Object.freeze({
    name: scriptOutputSchemaV1Id,
    version: 1,
    parse(value: unknown): ScriptOutputV1 {
      const validation = validateJsonAgainstSchema(value, outputSchema);
      if (!validation.valid || validation.value === undefined) {
        return validationError(validation.issues, validation.issuesTruncated);
      }

      const output = mapScriptOutput(validation.value);
      const issues = semanticIssues(output, allowedFactIds, policy);
      if (issues.length > 0) {
        return validationError(issues.slice(0, 50), issues.length > 50);
      }
      return output;
    },
  });
}
