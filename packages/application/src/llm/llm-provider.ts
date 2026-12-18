import {
  LLMProviderError,
} from "./llm-provider-error.js";

export interface LLMPrompt {
  readonly systemInstruction: string;
  readonly developerInstruction?: string;
  readonly userInstruction: string;
}

export interface LLMStructuredOutputSchema<TOutput> {
  readonly name: string;
  readonly version: number;
  readonly jsonSchema?:
    Readonly<Record<string, unknown>>;
  parse(value: unknown): TOutput;
}

export interface LLMGenerationLimits {
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

export interface LLMGenerationTrace {
  readonly operationName: string;
  readonly correlationId: string;
  readonly inputHash: string;
  readonly promptVersion: string;
}

export interface LLMGenerationRequest<TOutput> {
  readonly prompt: LLMPrompt;
  readonly outputSchema:
    LLMStructuredOutputSchema<TOutput>;
  readonly limits: LLMGenerationLimits;
  readonly trace: LLMGenerationTrace;
}

export interface LLMTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface LLMProviderMetadata {
  readonly provider: string;
  readonly model: string;
  readonly providerRequestId?: string;
}

export interface LLMGenerationResult<TOutput> {
  readonly output: TOutput;
  readonly usage: LLMTokenUsage;
  readonly metadata: LLMProviderMetadata;
}

export interface LLMProvider {
  generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>>;
}

export interface CreateLLMGenerationRequestInput<TOutput> {
  readonly prompt: LLMPrompt;
  readonly outputSchema:
    LLMStructuredOutputSchema<TOutput>;
  readonly limits: LLMGenerationLimits;
  readonly trace: LLMGenerationTrace;
}

export interface CreateLLMGenerationResultInput<TOutput> {
  readonly rawOutput: unknown;
  readonly outputSchema:
    LLMStructuredOutputSchema<TOutput>;
  readonly usage: LLMTokenUsage;
  readonly metadata: LLMProviderMetadata;
}

function assertNonBlank(
  name: string,
  value: unknown,
): void {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} must not be blank`);
  }
}

function assertPositiveInteger(
  name: string,
  value: number,
): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${name} must be a positive integer`,
    );
  }
}

function assertNonNegativeInteger(
  name: string,
  value: number,
): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(
      `${name} must be a non-negative integer`,
    );
  }
}

function assertPrompt(prompt: LLMPrompt): void {
  assertNonBlank(
    "prompt.systemInstruction",
    prompt.systemInstruction,
  );
  assertNonBlank(
    "prompt.userInstruction",
    prompt.userInstruction,
  );

  if (prompt.developerInstruction !== undefined) {
    assertNonBlank(
      "prompt.developerInstruction",
      prompt.developerInstruction,
    );
  }
}

function assertOutputSchema<TOutput>(
  schema: LLMStructuredOutputSchema<TOutput>,
): void {
  assertNonBlank("outputSchema.name", schema.name);
  assertPositiveInteger(
    "outputSchema.version",
    schema.version,
  );

  if (typeof schema.parse !== "function") {
    throw new Error(
      "outputSchema.parse must be a function",
    );
  }

  if (
    schema.jsonSchema !== undefined &&
    (
      schema.jsonSchema === null ||
      typeof schema.jsonSchema !== "object" ||
      Array.isArray(schema.jsonSchema)
    )
  ) {
    throw new Error(
      "outputSchema.jsonSchema must be an object",
    );
  }
}

function assertLimits(
  limits: LLMGenerationLimits,
): void {
  assertPositiveInteger(
    "limits.maxInputTokens",
    limits.maxInputTokens,
  );
  assertPositiveInteger(
    "limits.maxOutputTokens",
    limits.maxOutputTokens,
  );
  assertPositiveInteger(
    "limits.timeoutMs",
    limits.timeoutMs,
  );
  assertPositiveInteger(
    "limits.attemptNumber",
    limits.attemptNumber,
  );
  assertPositiveInteger(
    "limits.maxAttempts",
    limits.maxAttempts,
  );

  if (limits.attemptNumber > limits.maxAttempts) {
    throw new Error(
      "limits.attemptNumber must not exceed limits.maxAttempts",
    );
  }
}

function assertTrace(trace: LLMGenerationTrace): void {
  assertNonBlank(
    "trace.operationName",
    trace.operationName,
  );
  assertNonBlank(
    "trace.correlationId",
    trace.correlationId,
  );
  assertNonBlank("trace.inputHash", trace.inputHash);
  assertNonBlank(
    "trace.promptVersion",
    trace.promptVersion,
  );
}

function assertUsage(usage: LLMTokenUsage): void {
  assertNonNegativeInteger(
    "usage.inputTokens",
    usage.inputTokens,
  );
  assertNonNegativeInteger(
    "usage.outputTokens",
    usage.outputTokens,
  );
}

function assertMetadata(
  metadata: LLMProviderMetadata,
): void {
  assertNonBlank("metadata.provider", metadata.provider);
  assertNonBlank("metadata.model", metadata.model);

  if (metadata.providerRequestId !== undefined) {
    assertNonBlank(
      "metadata.providerRequestId",
      metadata.providerRequestId,
    );
  }
}

export function createLLMGenerationRequest<TOutput>(
  input: CreateLLMGenerationRequestInput<TOutput>,
): LLMGenerationRequest<TOutput> {
  assertPrompt(input.prompt);
  assertOutputSchema(input.outputSchema);
  assertLimits(input.limits);
  assertTrace(input.trace);

  const prompt: LLMPrompt = Object.freeze({
    systemInstruction:
      input.prompt.systemInstruction,
    ...(input.prompt.developerInstruction !== undefined
      ? {
          developerInstruction:
            input.prompt.developerInstruction,
        }
      : {}),
    userInstruction: input.prompt.userInstruction,
  });

  const outputSchema:
    LLMStructuredOutputSchema<TOutput> =
    Object.freeze({
      name: input.outputSchema.name,
      version: input.outputSchema.version,
      ...(input.outputSchema.jsonSchema === undefined
        ? {}
        : {
            jsonSchema:
              input.outputSchema.jsonSchema,
          }),
      parse: input.outputSchema.parse,
    });

  const limits: LLMGenerationLimits = Object.freeze({
    maxInputTokens: input.limits.maxInputTokens,
    maxOutputTokens: input.limits.maxOutputTokens,
    timeoutMs: input.limits.timeoutMs,
    attemptNumber: input.limits.attemptNumber,
    maxAttempts: input.limits.maxAttempts,
  });

  const trace: LLMGenerationTrace = Object.freeze({
    operationName: input.trace.operationName,
    correlationId: input.trace.correlationId,
    inputHash: input.trace.inputHash,
    promptVersion: input.trace.promptVersion,
  });

  return Object.freeze({
    prompt,
    outputSchema,
    limits,
    trace,
  });
}

export function parseLLMStructuredOutput<TOutput>(
  schema: LLMStructuredOutputSchema<TOutput>,
  value: unknown,
): TOutput {
  assertOutputSchema(schema);

  try {
    return schema.parse(value);
  } catch (error) {
    if (
      error instanceof LLMProviderError &&
      error.classification === "VALIDATION" &&
      error.code === "LLM_OUTPUT_VALIDATION_FAILED"
    ) {
      throw error;
    }

    throw new LLMProviderError({
      classification: "VALIDATION",
      code: "LLM_OUTPUT_VALIDATION_FAILED",
      message:
        "The LLM output did not satisfy the local structured output schema.",
      details: {
        schemaName: schema.name,
        schemaVersion: schema.version,
      },
    });
  }
}

export function createLLMGenerationResult<TOutput>(
  input: CreateLLMGenerationResultInput<TOutput>,
): LLMGenerationResult<TOutput> {
  assertUsage(input.usage);
  assertMetadata(input.metadata);

  const usage: LLMTokenUsage = Object.freeze({
    inputTokens: input.usage.inputTokens,
    outputTokens: input.usage.outputTokens,
  });

  const metadata: LLMProviderMetadata = Object.freeze({
    provider: input.metadata.provider,
    model: input.metadata.model,
    ...(input.metadata.providerRequestId !== undefined
      ? {
          providerRequestId:
            input.metadata.providerRequestId,
        }
      : {}),
  });

  return Object.freeze({
    output: parseLLMStructuredOutput(
      input.outputSchema,
      input.rawOutput,
    ),
    usage,
    metadata,
  });
}
