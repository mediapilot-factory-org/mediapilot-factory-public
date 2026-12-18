import assert from "node:assert/strict";
import test from "node:test";

import {
  createLLMGenerationRequest,
  LLMProviderError,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
} from "@mediapilot/application";

import {
  openAIScriptTokenBudgetExhaustedCode,
  withOpenAIScriptTokenBudgetGuard,
} from "../../src/handlers/openai-script-budget-guard.js";

function request(): LLMGenerationRequest<Readonly<Record<string, unknown>>> {
  return createLLMGenerationRequest({
    prompt: {
      systemInstruction: "Return JSON.",
      userInstruction: "Generate the Script.",
    },
    outputSchema: {
      name: "test-script",
      version: 1,
      parse(value: unknown) {
        return value as Readonly<Record<string, unknown>>;
      },
    },
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens: 8_192,
      timeoutMs: 120_000,
      attemptNumber: 1,
      maxAttempts: 3,
    },
    trace: {
      operationName: "editorial.generate_script",
      correlationId: "correlation-1",
      inputHash: "input-hash-1",
      promptVersion: "prompt-v3",
    },
  });
}

class ThrowingProvider implements LLMProvider {
  public calls = 0;

  public constructor(private readonly error: Error) {}

  public async generate<TOutput>(
    _request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.calls += 1;
    throw this.error;
  }
}

test("maps max_output_tokens to a non-repairable permanent Script failure", async () => {
  const delegate = new ThrowingProvider(
    new LLMProviderError({
      classification: "VALIDATION",
      code: "LLM_OUTPUT_VALIDATION_FAILED",
      message: "Structured output was incomplete.",
      details: {
        reason: "max_output_tokens",
      },
    }),
  );
  const guarded = withOpenAIScriptTokenBudgetGuard(delegate);

  await assert.rejects(
    guarded.generate(request()),
    (error: unknown) => {
      assert.ok(error instanceof LLMProviderError);
      assert.equal(error.classification, "PERMANENT");
      assert.equal(error.code, openAIScriptTokenBudgetExhaustedCode);
      assert.deepEqual(error.details, {
        reason: "max_output_tokens",
        maxOutputTokens: 8_192,
      });
      return true;
    },
  );
  assert.equal(delegate.calls, 1);
});

test("preserves ordinary repairable structured-output validation failures", async () => {
  const original = new LLMProviderError({
    classification: "VALIDATION",
    code: "LLM_OUTPUT_VALIDATION_FAILED",
    message: "Structured output violated the local schema.",
    details: {
      reason: "schema",
    },
  });
  const delegate = new ThrowingProvider(original);
  const guarded = withOpenAIScriptTokenBudgetGuard(delegate);

  await assert.rejects(
    guarded.generate(request()),
    (error: unknown) => error === original,
  );
  assert.equal(delegate.calls, 1);
});

test("removes unsupported string length keywords only from the OpenAI Script transport schema", async () => {
  const captured: LLMGenerationRequest<unknown>[] = [];
  const delegate: LLMProvider = Object.freeze({
    async generate<TOutput>(
      providerRequest: LLMGenerationRequest<TOutput>,
    ): Promise<LLMGenerationResult<TOutput>> {
      captured.push(
        providerRequest as LLMGenerationRequest<unknown>,
      );
      return Object.freeze({
        output: Object.freeze({}) as TOutput,
        usage: Object.freeze({ inputTokens: 1, outputTokens: 1 }),
        metadata: Object.freeze({ provider: "OpenAI", model: "GPT-5.6 Luna" }),
      });
    },
  });
  const guarded = withOpenAIScriptTokenBudgetGuard(delegate);
  const original = createLLMGenerationRequest({
    ...request(),
    outputSchema: {
      ...request().outputSchema,
      jsonSchema: {
        type: "object",
        additionalProperties: false,
        required: ["narration", "sections"],
        properties: {
          narration: {
            type: "string",
            minLength: 40,
            maxLength: 110,
            pattern: "^[A-Za-z ]+$",
          },
          sections: {
            type: "array",
            minItems: 1,
            maxItems: 128,
            items: {
              type: "string",
              minLength: 1,
              maxLength: 24,
              pattern: "^[A-Za-z]+$",
            },
          },
        },
      },
    },
  });

  await guarded.generate(original);
  assert.equal(captured.length, 1);
  const transported = captured[0];
  assert.ok(transported !== undefined);
  assert.deepEqual(transported.outputSchema.jsonSchema, {
    type: "object",
    additionalProperties: false,
    required: ["narration", "sections"],
    properties: {
      narration: {
        type: "string",
        pattern: "^[A-Za-z ]+$",
      },
      sections: {
        type: "array",
        minItems: 1,
        maxItems: 128,
        items: {
          type: "string",
          pattern: "^[A-Za-z]+$",
        },
      },
    },
  });
  assert.equal(
    (original.outputSchema.jsonSchema?.properties as Record<string, Record<string, unknown>>)
      .narration?.maxLength,
    110,
  );
});
