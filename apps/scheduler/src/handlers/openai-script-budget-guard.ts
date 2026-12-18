import {
  LLMProviderError,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
} from "@mediapilot/application";

export const openAIScriptTokenBudgetExhaustedCode =
  "OPENAI_SCRIPT_TOKEN_BUDGET_EXHAUSTED";

const unsupportedOpenAIStringTransportKeywords =
  new Set(["minLength", "maxLength"]);

function exhaustedMaxOutputTokens(error: LLMProviderError): boolean {
  return (
    error.code === "LLM_OUTPUT_VALIDATION_FAILED" &&
    error.details?.["reason"] === "max_output_tokens"
  );
}

function sanitizeOpenAIScriptSchemaValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return Object.freeze(
      value.map((item) => sanitizeOpenAIScriptSchemaValue(item)),
    );
  }

  if (typeof value !== "object") {
    return value;
  }

  return Object.freeze(
    Object.fromEntries(
      Object.entries(value as Readonly<Record<string, unknown>>)
        .filter(
          ([key]) =>
            !unsupportedOpenAIStringTransportKeywords.has(key),
        )
        .map(([key, item]) => [
          key,
          sanitizeOpenAIScriptSchemaValue(item),
        ]),
    ),
  );
}

function sanitizeOpenAIScriptRequest<TOutput>(
  request: LLMGenerationRequest<TOutput>,
): LLMGenerationRequest<TOutput> {
  const jsonSchema = request.outputSchema.jsonSchema;
  if (jsonSchema === undefined) return request;

  return Object.freeze({
    ...request,
    outputSchema: Object.freeze({
      ...request.outputSchema,
      jsonSchema: sanitizeOpenAIScriptSchemaValue(
        jsonSchema,
      ) as Readonly<Record<string, unknown>>,
    }),
  });
}

/**
 * Production Script-only OpenAI boundary.
 *
 * - Removes provider-unsupported string length keywords from the strict
 *   transport schema while retaining the provider-neutral schema for local
 *   business validation after generation.
 * - Prevents Script repair from replaying a provider call that already proved
 *   the configured OpenAI output token ceiling is insufficient.
 */
export function withOpenAIScriptTokenBudgetGuard(
  delegate: LLMProvider,
): LLMProvider {
  return Object.freeze({
    async generate<TOutput>(
      request: LLMGenerationRequest<TOutput>,
    ): Promise<LLMGenerationResult<TOutput>> {
      try {
        return await delegate.generate(
          sanitizeOpenAIScriptRequest(request),
        );
      } catch (error) {
        if (
          error instanceof LLMProviderError &&
          exhaustedMaxOutputTokens(error)
        ) {
          throw new LLMProviderError({
            classification: "PERMANENT",
            code: openAIScriptTokenBudgetExhaustedCode,
            message:
              "OpenAI exhausted the configured Script output token budget before completing the structured response.",
            details: Object.freeze({
              reason: "max_output_tokens",
              maxOutputTokens:
                request.limits.maxOutputTokens,
            }),
          });
        }

        throw error;
      }
    },
  });
}
