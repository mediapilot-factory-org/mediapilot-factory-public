import {
  DomainError,
  type ScriptOutputV1,
  type ScriptVersion,
} from "@mediapilot/domain";

import {
  createLLMGenerationRequest,
  parseLLMStructuredOutput,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMStructuredOutputSchema,
} from "../llm/llm-provider.js";
import {
  LLMPricingPolicyError,
  llmPricingPolicyInvalidCode,
} from "../llm/llm-pricing-policy.js";
import {
  LLMProviderError,
} from "../llm/llm-provider-error.js";
import {
  LLMProviderRunRecorder,
} from "../llm/llm-provider-run-recorder.js";
import type {
  LLMProviderIdentity,
} from "../llm/provider-run.repository.js";
import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import {
  assertPreparedScriptPromptContextV1,
} from "../story/build-story-prompt-context.js";
import type {
  PreparedStoryPromptContextV1,
} from "../story/story-prompt-context.js";
import {
  CreateScriptVersion,
} from "./create-script-version.js";
import {
  createScriptOutputSchemaV1,
  createScriptOutputValidationContextV1,
  deriveScriptOutputWordCountV1,
  scriptOutputSchemaV1Id,
} from "./script-output-schema-v1.js";

export const scriptRepairPolicyInvalidCode =
  "SCRIPT_REPAIR_POLICY_INVALID";
export const llmRepairAttemptsExhaustedCode =
  "LLM_REPAIR_ATTEMPTS_EXHAUSTED";

const maximumRepairAttemptsV1 = 2;
const maximumRepairDiagnostics = 20;
const maximumDiagnosticPathLength = 256;
const maximumDiagnosticCodeLength = 64;
const operationName = "script.generate-version";

interface PublishedRepairConstraintV1 {
  readonly keyword: string;
  readonly value: number;
  readonly observedValue: number | null;
  readonly adjustment: string;
}

interface ScriptRepairDiagnosticV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
  readonly publishedConstraint?:
    PublishedRepairConstraintV1;
}

interface ScriptRepairDiagnosticsV1 {
  readonly issues: readonly ScriptRepairDiagnosticV1[];
  readonly issuesTruncated: boolean;
  readonly observedNarratedWordCount: number | null;
}

export interface GenerateScriptVersionInput {
  /** OWNER-authorized fallback: no repair or second paid attempt. */
  readonly singleAttempt?: boolean;
  readonly context: PreparedStoryPromptContextV1;
  readonly formatKey: string;
  readonly correlationId: string;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
}

export class ScriptRepairPolicyError extends Error {
  public readonly code = scriptRepairPolicyInvalidCode;

  public constructor() {
    super("Published Script repair policy is invalid.");
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "ScriptRepairPolicyError";
  }
}

function isPlainObject(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const scriptJsonObjectTransportSchemaId =
  "mediapilot://transport/script-json-object/v1";

function createScriptJsonObjectTransportSchema(
  jsonSchema: Readonly<Record<string, unknown>>,
): LLMStructuredOutputSchema<
  Readonly<Record<string, unknown>>
> {
  return Object.freeze({
    name: scriptJsonObjectTransportSchemaId,
    version: 1,
    jsonSchema,
    parse(
      value: unknown,
    ): Readonly<Record<string, unknown>> {
      if (!isPlainObject(value)) {
        throw new LLMProviderError({
          classification: "VALIDATION",
          code: "LLM_OUTPUT_VALIDATION_FAILED",
          message:
            "The provider did not return a JSON object.",
          details: {
            schemaName:
              scriptJsonObjectTransportSchemaId,
            schemaVersion: 1,
          },
        });
      }

      return value;
    },
  });
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer`);
  }

  return value;
}

function nonBlank(name: string, value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }

  return value.trim();
}

function readMaximumRepairAttempts(
  modelPolicy: Readonly<Record<string, unknown>>,
): number {
  const policyVersion = modelPolicy["policyVersion"];
  const value = modelPolicy["maxRepairAttempts"];

  if (
    policyVersion !== 1 ||
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > maximumRepairAttemptsV1
  ) {
    throw new ScriptRepairPolicyError();
  }

  return value;
}

function readPublishedProviderIdentity(
  modelPolicy: Readonly<Record<string, unknown>>,
): LLMProviderIdentity {
  const provider =
    modelPolicy["providerFamily"];

  const model =
    modelPolicy["model"];

  if (
    modelPolicy["policyVersion"] !== 1 ||
    typeof provider !== "string" ||
    provider.trim() === "" ||
    typeof model !== "string" ||
    model.trim() === ""
  ) {
    throw new LLMPricingPolicyError(
      llmPricingPolicyInvalidCode,
      "Published Script model policy must identify a provider and model.",
    );
  }

  return Object.freeze({
    provider: provider.trim(),
    model: model.trim(),
  });
}

function isRepairableValidationError(
  error: unknown,
): error is LLMProviderError {
  return (
    error instanceof LLMProviderError &&
    error.classification === "VALIDATION" &&
    error.code === "LLM_OUTPUT_VALIDATION_FAILED"
  );
}

function compareDiagnostics(
  left: ScriptRepairDiagnosticV1,
  right: ScriptRepairDiagnosticV1,
): number {
  if (left.path !== right.path) {
    return left.path < right.path ? -1 : 1;
  }
  if (left.code !== right.code) {
    return left.code < right.code ? -1 : 1;
  }
  if (left.message !== right.message) {
    return left.message < right.message ? -1 : 1;
  }
  return 0;
}

function boundedString(
  value: unknown,
  maximumLength: number,
): Readonly<{
  value: string | null;
  truncated: boolean;
}> {
  if (typeof value !== "string" || value.trim() === "") {
    return Object.freeze({ value: null, truncated: true });
  }

  const normalized = value.trim();
  if (normalized.length <= maximumLength) {
    return Object.freeze({ value: normalized, truncated: false });
  }

  return Object.freeze({
    value: normalized.slice(0, maximumLength),
    truncated: true,
  });
}

function localDiagnosticMessage(): string {
  return "The locally validated Script output violates this constraint.";
}

function readObservedNarratedWordCount(
  value: unknown,
): number | null {
  if (!isPlainObject(value)) {
    return null;
  }

  const metadata = value["metadata"];
  if (!isPlainObject(metadata)) {
    return null;
  }

  const wordCount = metadata["wordCount"];
  if (
    typeof wordCount !== "number" ||
    !Number.isSafeInteger(wordCount) ||
    wordCount < 0
  ) {
    return null;
  }

  return wordCount;
}

const schemaBoundKeywordByDiagnosticCode:
  Readonly<Record<string, string>> = Object.freeze({
    SCHEMA_MIN_LENGTH: "minLength",
    SCHEMA_MAX_LENGTH: "maxLength",
    SCHEMA_MIN_ITEMS: "minItems",
    SCHEMA_MAX_ITEMS: "maxItems",
    SCHEMA_MINIMUM: "minimum",
    SCHEMA_MAXIMUM: "maximum",
  });

function parseDiagnosticPath(
  path: string,
): readonly (string | number)[] | null {
  if (path === "$") {
    return Object.freeze([]);
  }
  if (!path.startsWith("$")) {
    return null;
  }

  const segments: Array<string | number> = [];
  const pattern =
    /\.([A-Za-z_$][A-Za-z0-9_$]*)|\[(\d+)\]/gu;
  let cursor = 1;

  for (const match of path.slice(1).matchAll(pattern)) {
    const start = 1 + (match.index ?? -1);
    if (start !== cursor) {
      return null;
    }

    if (match[1] !== undefined) {
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      const index = Number(match[2]);
      if (!Number.isSafeInteger(index)) {
        return null;
      }
      segments.push(index);
    } else {
      return null;
    }

    cursor = start + match[0].length;
  }

  return cursor === path.length
    ? Object.freeze(segments)
    : null;
}

function readSchemaAtDiagnosticPath(
  outputSchema: Readonly<Record<string, unknown>>,
  segments: readonly (string | number)[],
): Readonly<Record<string, unknown>> | null {
  let current: Readonly<Record<string, unknown>> =
    outputSchema;

  for (const segment of segments) {
    const container = typeof segment === "number"
      ? current["items"]
      : current["properties"];

    if (!isPlainObject(container)) {
      return null;
    }

    const next = typeof segment === "number"
      ? container
      : container[segment];

    if (!isPlainObject(next)) {
      return null;
    }

    current = next;
  }

  return current;
}

function readCandidateAtDiagnosticPath(
  outputCandidate: unknown,
  segments: readonly (string | number)[],
): unknown {
  let current = outputCandidate;

  for (const segment of segments) {
    if (typeof segment === "number") {
      if (!Array.isArray(current) || segment >= current.length) {
        return undefined;
      }
      current = current[segment];
      continue;
    }

    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }

  return current;
}

function publishedConstraintAdjustment(
  code: string,
): string {
  switch (code) {
    case "SCHEMA_MIN_LENGTH":
      return "EXPAND_TO_MINIMUM";
    case "SCHEMA_MAX_LENGTH":
      return "SHORTEN_TO_MAXIMUM";
    case "SCHEMA_MIN_ITEMS":
      return "ADD_TO_MINIMUM";
    case "SCHEMA_MAX_ITEMS":
      return "REMOVE_TO_MAXIMUM";
    case "SCHEMA_MINIMUM":
      return "RAISE_TO_MINIMUM";
    case "SCHEMA_MAXIMUM":
      return "LOWER_TO_MAXIMUM";
    default:
      return "MATCH_PUBLISHED_BOUND";
  }
}

function createPublishedRepairConstraint(
  outputSchema: Readonly<Record<string, unknown>>,
  outputCandidate: unknown,
  path: string,
  code: string,
): PublishedRepairConstraintV1 | null {
  const keyword = schemaBoundKeywordByDiagnosticCode[code];
  const segments = parseDiagnosticPath(path);
  if (keyword === undefined || segments === null) {
    return null;
  }

  const schema =
    readSchemaAtDiagnosticPath(outputSchema, segments);
  const publishedValue = schema?.[keyword];
  if (
    typeof publishedValue !== "number" ||
    !Number.isSafeInteger(publishedValue)
  ) {
    return null;
  }

  const candidate =
    readCandidateAtDiagnosticPath(outputCandidate, segments);
  const observedValue =
    typeof candidate === "string" || Array.isArray(candidate)
      ? candidate.length
      : typeof candidate === "number" &&
          Number.isFinite(candidate)
        ? candidate
        : null;

  return Object.freeze({
    keyword,
    value: publishedValue,
    observedValue,
    adjustment:
      publishedConstraintAdjustment(code),
  });
}

function createNarratedWordRepairTarget(
  context: ReturnType<typeof assertPreparedScriptPromptContextV1>,
  diagnostics: ScriptRepairDiagnosticsV1,
): Readonly<Record<string, unknown>> {
  const publishedRange =
    context.modelPolicy["scriptTargetWords"];
  let targetNarratedWordCount: number | null = null;
  let wordCountAdjustment = "REWRITE_TO_TARGET";

  if (isPlainObject(publishedRange)) {
    const minimum = publishedRange["minimum"];
    const maximum = publishedRange["maximum"];

    if (
      typeof minimum === "number" &&
      Number.isSafeInteger(minimum) &&
      typeof maximum === "number" &&
      Number.isSafeInteger(maximum) &&
      minimum > 0 &&
      maximum >= minimum
    ) {
      targetNarratedWordCount =
        Math.floor((minimum + maximum) / 2);

      const observed =
        diagnostics.observedNarratedWordCount;
      if (observed !== null) {
        wordCountAdjustment = observed < minimum
          ? "EXPAND_TO_TARGET"
          : observed > maximum
            ? "SHORTEN_TO_TARGET"
            : "PRESERVE_IN_RANGE";
      }
    }
  }

  return Object.freeze({
    publishedRange,
    targetNarratedWordCount,
    observedNarratedWordCount:
      diagnostics.observedNarratedWordCount,
    wordCountAdjustment,
  });
}

function emptyProviderDiagnostics(
  outputCandidate?: unknown,
): ScriptRepairDiagnosticsV1 {
  return Object.freeze({
    issues: Object.freeze([]),
    issuesTruncated: true,
    observedNarratedWordCount:
      readObservedNarratedWordCount(outputCandidate),
  });
}

function normalizeLocalDiagnostics(
  error: LLMProviderError,
  outputCandidate: unknown,
  outputSchema: Readonly<Record<string, unknown>>,
): ScriptRepairDiagnosticsV1 {
  const details = error.details;
  if (
    details === undefined ||
    details["schemaId"] !== scriptOutputSchemaV1Id ||
    !Array.isArray(details["issues"])
  ) {
    return emptyProviderDiagnostics(outputCandidate);
  }

  let issuesTruncated = details["issuesTruncated"] === true;
  if (
    details["issuesTruncated"] !== undefined &&
    typeof details["issuesTruncated"] !== "boolean"
  ) {
    issuesTruncated = true;
  }

  const unique = new Map<string, ScriptRepairDiagnosticV1>();
  for (const rawIssue of details["issues"]) {
    if (!isPlainObject(rawIssue)) {
      issuesTruncated = true;
      continue;
    }

    const path = boundedString(
      rawIssue["path"],
      maximumDiagnosticPathLength,
    );
    const code = boundedString(
      rawIssue["code"],
      maximumDiagnosticCodeLength,
    );

    if (
      path.value === null ||
      code.value === null ||
      !path.value.startsWith("$") ||
      !/^[A-Z0-9_]+$/.test(code.value)
    ) {
      issuesTruncated = true;
      continue;
    }

    if (path.truncated || code.truncated) {
      issuesTruncated = true;
    }

    const publishedConstraint =
      createPublishedRepairConstraint(
        outputSchema,
        outputCandidate,
        path.value,
        code.value,
      );
    const diagnostic = Object.freeze({
      path: path.value,
      code: code.value,
      message: localDiagnosticMessage(),
      ...(publishedConstraint === null
        ? {}
        : { publishedConstraint }),
    });
    const key = `${diagnostic.path}\u0000${diagnostic.code}`;

    if (unique.has(key)) {
      issuesTruncated = true;
      continue;
    }

    unique.set(key, diagnostic);
  }

  const sorted = [...unique.values()].sort(compareDiagnostics);
  if (sorted.length > maximumRepairDiagnostics) {
    issuesTruncated = true;
  }

  return Object.freeze({
    issues: Object.freeze(sorted.slice(0, maximumRepairDiagnostics)),
    issuesTruncated,
    observedNarratedWordCount:
      readObservedNarratedWordCount(outputCandidate),
  });
}

function createInitialUserInstruction(
  context: ReturnType<typeof assertPreparedScriptPromptContextV1>,
): string {
  return context.userInstruction;
}

function createRepairUserInstruction(
  context: ReturnType<typeof assertPreparedScriptPromptContextV1>,
  repairAttempt: number,
  maxRepairAttempts: number,
  diagnostics: ScriptRepairDiagnosticsV1,
): string {
  return canonicalizeJsonValue({
    version: 1,
    action: "REPAIR_SCRIPT_OUTPUT",
    repairAttempt,
    maxRepairAttempts,
    instruction:
      "Return one complete corrected JSON document only. Correct every listed diagnostic against outputContract and treat that published contract as normative. When a diagnostic includes publishedConstraint, apply its exact value and adjustment without reproducing the invalid text. Narrated word count is computed from hook, sections[].narration and conclusion only. When SCRIPT_WORD_COUNT_OUT_OF_RANGE is listed, rewrite those narrated fields to targetNarratedWordCount and keep metadata.wordCount consistent. Do not use Markdown, comments, prefixes or suffixes.",
    constraints: {
      preserveApprovedFacts: true,
      preserveEditorialRules: true,
      preserveTargetDuration: true,
      preserveTargetWordRange: true,
      includeRawInvalidOutput: false,
    },
    repairTargets: {
      scriptTargetWords:
        context.modelPolicy["scriptTargetWords"],
      narratedWordCount:
        createNarratedWordRepairTarget(
          context,
          diagnostics,
        ),
      targetDurationMinutes:
        context.targetDurationMinutes,
    },
    scriptInput: context.payload,
    outputContract: context.outputSchema,
    diagnostics,
  });
}

function throwRepairExhausted(
  attemptCount: number,
  maxRepairAttempts: number,
  diagnostics: ScriptRepairDiagnosticsV1,
): never {
  throw new LLMProviderError({
    classification: "VALIDATION",
    code: llmRepairAttemptsExhaustedCode,
    message:
      "The Script output remained invalid after the bounded repair sequence.",
    details: {
      attemptCount,
      maxRepairAttempts,
      schemaId: scriptOutputSchemaV1Id,
      issues: diagnostics.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message,
        ...(issue.publishedConstraint === undefined
          ? {}
          : {
              publishedConstraint: {
                keyword:
                  issue.publishedConstraint.keyword,
                value:
                  issue.publishedConstraint.value,
                observedValue:
                  issue.publishedConstraint.observedValue,
                adjustment:
                  issue.publishedConstraint.adjustment,
              },
            }),
      })),
      issuesTruncated: diagnostics.issuesTruncated,
      observedNarratedWordCount:
        diagnostics.observedNarratedWordCount,
    },
  });
}

export class GenerateScriptVersion {
  public constructor(
    private readonly provider: LLMProvider,
    private readonly providerRunRecorder:
      LLMProviderRunRecorder,
    private readonly createScriptVersion: CreateScriptVersion,
  ) {}

  public async execute(
    input: GenerateScriptVersionInput,
  ): Promise<ScriptVersion> {
    const context = assertPreparedScriptPromptContextV1(
      input.context,
    );
    if (context.documentaryDuration !== undefined) {
      throw new DomainError("EDITORIAL_FALLBACK_NOT_AUTHORIZED", "Documentary Scripts require a reviewed editorial dossier.");
    }
    const formatKey = nonBlank("formatKey", input.formatKey);
    const correlationId = nonBlank(
      "correlationId",
      input.correlationId,
    );
    const maxOutputTokens = positiveInteger(
      "maxOutputTokens",
      input.maxOutputTokens,
    );
    const timeoutMs = positiveInteger(
      "timeoutMs",
      input.timeoutMs,
    );
    const publishedRepairAttempts = readMaximumRepairAttempts(
      context.modelPolicy,
    );
    const maxRepairAttempts = input.singleAttempt === true ? 0 : publishedRepairAttempts;

    const providerIdentity =
      readPublishedProviderIdentity(
        context.modelPolicy,
      );

    const maxAttempts = 1 + maxRepairAttempts;
    const validationContext =
      createScriptOutputValidationContextV1(
        context.payload.editorialRules?.forbiddenPatterns,
        [
          context.systemInstruction,
          context.developerInstruction,
        ],
      );
    const outputSchema = createScriptOutputSchemaV1({
      outputSchema: context.outputSchema,
      modelPolicy: context.modelPolicy,
      allowedFactIds: context.facts.map((fact) => fact.id),
      forbiddenPatterns: validationContext.forbiddenPatterns,
    });
    const transportOutputSchema =
      createScriptJsonObjectTransportSchema(
        context.outputSchema,
      );
    let diagnostics = emptyProviderDiagnostics();

    for (
      let attemptNumber = 1;
      attemptNumber <= maxAttempts;
      attemptNumber += 1
    ) {
      const userInstruction = attemptNumber === 1
        ? createInitialUserInstruction(context)
        : createRepairUserInstruction(
            context,
            attemptNumber - 1,
            maxRepairAttempts,
            diagnostics,
          );
      const request = createLLMGenerationRequest<Readonly<Record<string, unknown>>>({
        prompt: {
          systemInstruction: context.systemInstruction,
          ...(context.developerInstruction === null
            ? {}
            : {
                developerInstruction:
                  context.developerInstruction,
              }),
          userInstruction,
        },
        outputSchema:
          transportOutputSchema,
        limits: {
          maxInputTokens: context.maxTokens,
          maxOutputTokens,
          timeoutMs,
          attemptNumber,
          maxAttempts,
        },
        trace: {
          operationName,
          correlationId,
          inputHash: context.inputHash,
          promptVersion: context.promptVersionId,
        },
      });

      const startedProviderRun =
        await this.providerRunRecorder.start(
          context.snapshot.workspaceId,
          request,
          providerIdentity,
        );

      let result:
        LLMGenerationResult<Readonly<Record<string, unknown>>>;

      try {
        result = await this.provider.generate(request);
      } catch (error) {
        await this.providerRunRecorder.finalizeFailure(
          startedProviderRun,
          error,
        );

        if (!isRepairableValidationError(error)) {
          throw error;
        }

        const nextDiagnostics =
          emptyProviderDiagnostics();

        if (attemptNumber === maxAttempts) {
          return throwRepairExhausted(
            attemptNumber,
            maxRepairAttempts,
            nextDiagnostics,
          );
        }

        diagnostics = nextDiagnostics;
        continue;
      }

      if (input.singleAttempt === true &&
          (result.usage.inputTokens > context.maxTokens || result.usage.outputTokens > maxOutputTokens)) {
        const error = new LLMProviderError({ classification: "UNKNOWN_RESULT", code: "EDITORIAL_FALLBACK_USAGE_EXCEEDED",
          message: "Provider usage exceeded the reserved token bounds; reconciliation is required." });
        await this.providerRunRecorder.finalizeFailure(startedProviderRun, error, result);
        throw error;
      }
      let output: ScriptOutputV1;
      let businessOutputCandidate: unknown =
        result.output;

      try {
        businessOutputCandidate =
          deriveScriptOutputWordCountV1(
            result.output,
          );

        output = parseLLMStructuredOutput(
          outputSchema,
          businessOutputCandidate,
        );
      } catch (error) {
        await this.providerRunRecorder.finalizeFailure(
          startedProviderRun,
          error,
          result,
        );

        if (!isRepairableValidationError(error)) {
          throw error;
        }

        const nextDiagnostics =
          normalizeLocalDiagnostics(
            error,
            businessOutputCandidate,
            context.outputSchema,
          );

        if (attemptNumber === maxAttempts) {
          return throwRepairExhausted(
            attemptNumber,
            maxRepairAttempts,
            nextDiagnostics,
          );
        }

        diagnostics = nextDiagnostics;
        continue;
      }

      await this.providerRunRecorder.finalizeSuccess(
        startedProviderRun,
        result,
      );

      return this.createScriptVersion.execute({
        context,
        rawOutput: output,
        formatKey,
        providerRunId: startedProviderRun.id,
      });
    }

    throw new Error("Script repair sequence terminated unexpectedly");
  }
}
