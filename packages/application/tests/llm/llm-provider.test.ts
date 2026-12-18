import assert from "node:assert/strict";
import test from "node:test";

import {
  LLMProviderError,
  createLLMGenerationRequest,
  createLLMGenerationResult,
  llmProviderErrorClassifications,
  parseLLMStructuredOutput,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMProviderFailure,
  type LLMProviderFailureDetailValue,
  type LLMStructuredOutputSchema,
  type LLMTokenUsage,
} from "../../src/index.js";

interface ScriptOutline {
  readonly title: string;
  readonly factIds: readonly string[];
}

const outlineSchema: LLMStructuredOutputSchema<ScriptOutline> = {
  name: "script-outline",
  version: 1,
  parse(value: unknown): ScriptOutline {
    if (
      typeof value !== "object" ||
      value === null ||
      !("title" in value) ||
      typeof value.title !== "string" ||
      !("factIds" in value) ||
      !Array.isArray(value.factIds)
    ) {
      throw new Error("invalid outline");
    }

    const factIds = value.factIds.map(
      (factId: unknown): string => {
        if (typeof factId !== "string") {
          throw new Error("invalid outline fact ID");
        }

        return factId;
      },
    );

    return {
      title: value.title,
      factIds,
    };
  },
};

function validRequestInput() {
  return {
    prompt: {
      systemInstruction:
        "Return only a structured script outline.",
      developerInstruction:
        "Use the approved editorial style.",
      userInstruction:
        "Create an outline from the approved Story facts.",
    },
    outputSchema: outlineSchema,
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens: 2_000,
      timeoutMs: 30_000,
      attemptNumber: 1,
      maxAttempts: 2,
    },
    trace: {
      operationName: "script.generate",
      correlationId:
        "91000000-0000-4000-8000-000000000001",
      inputHash: "input-hash-1",
      promptVersion: "script.v1",
    },
  };
}

class FakeLLMProvider implements LLMProvider {
  public observedPrompt:
    LLMGenerationRequest<ScriptOutline>["prompt"] |
    undefined;

  public observedLimits:
    LLMGenerationRequest<ScriptOutline>["limits"] |
    undefined;

  public observedTrace:
    LLMGenerationRequest<ScriptOutline>["trace"] |
    undefined;

  public constructor(
    private readonly rawOutput: unknown,
  ) {}

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.observedPrompt = request.prompt;
    this.observedLimits = request.limits;
    this.observedTrace = request.trace;

    return createLLMGenerationResult({
      rawOutput: this.rawOutput,
      outputSchema: request.outputSchema,
      usage: {
        inputTokens: 321,
        outputTokens: 123,
      },
      metadata: {
        provider: "fake-local",
        model: "fake-structured-v1",
        providerRequestId: "fake-request-1",
      },
    });
  }
}

class AlternativeLLMProvider implements LLMProvider {
  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    return createLLMGenerationResult({
      rawOutput: {
        title: "Alternative outline",
        factIds: ["fact-2"],
      },
      outputSchema: request.outputSchema,
      usage: {
        inputTokens: 10,
        outputTokens: 20,
      },
      metadata: {
        provider: "alternative-local",
        model: "alternative-v1",
      },
    });
  }
}

test(
  "a provider implements the neutral generic contract without an SDK",
  async () => {
    const provider = new FakeLLMProvider({
      title: "Verified outline",
      factIds: ["fact-1"],
    });
    const request = createLLMGenerationRequest(
      validRequestInput(),
    );

    const result = await provider.generate(request);

    assert.deepEqual(provider.observedPrompt, request.prompt);
    assert.deepEqual(provider.observedLimits, request.limits);
    assert.deepEqual(provider.observedTrace, request.trace);
    assert.deepEqual(result, {
      output: {
        title: "Verified outline",
        factIds: ["fact-1"],
      },
      usage: {
        inputTokens: 321,
        outputTokens: 123,
      },
      metadata: {
        provider: "fake-local",
        model: "fake-structured-v1",
        providerRequestId: "fake-request-1",
      },
    });
  },
);

test(
  "the structured output parser receives unknown and produces TOutput",
  () => {
    const raw: unknown = {
      title: "Parsed outline",
      factIds: ["fact-1"],
    };
    let observed: unknown;

    const schema: LLMStructuredOutputSchema<ScriptOutline> = {
      name: "observed-outline",
      version: 2,
      parse(value: unknown) {
        observed = value;
        return outlineSchema.parse(value);
      },
    };

    const output = parseLLMStructuredOutput(schema, raw);

    assert.equal(observed, raw);
    assert.equal(output.title, "Parsed outline");
  },
);

test(
  "the provider-neutral request preserves an optional JSON Schema",
  () => {
    const jsonSchema = Object.freeze({
      type: "object",
      properties: Object.freeze({}),
      required: Object.freeze([]),
      additionalProperties: false,
    });

    const request = createLLMGenerationRequest({
      ...validRequestInput(),
      outputSchema: {
        ...outlineSchema,
        jsonSchema,
      },
    });

    assert.equal(
      request.outputSchema.jsonSchema,
      jsonSchema,
    );
    assert.equal(
      Object.isFrozen(request.outputSchema),
      true,
    );
  },
);

test(
  "a second implementation can satisfy the same provider port",
  async () => {
    const provider: LLMProvider =
      new AlternativeLLMProvider();

    const result = await provider.generate(
      createLLMGenerationRequest(validRequestInput()),
    );

    assert.equal(
      result.metadata.provider,
      "alternative-local",
    );
    assert.equal(result.output.title, "Alternative outline");
  },
);

test(
  "the six official error classifications are stable and exhaustive",
  () => {
    assert.deepEqual(
      llmProviderErrorClassifications,
      [
        "TRANSIENT",
        "RATE_LIMIT",
        "AUTH",
        "VALIDATION",
        "PERMANENT",
        "UNKNOWN_RESULT",
      ],
    );
  },
);

for (const classification of llmProviderErrorClassifications) {
  test(
    `${classification} propagates through the provider boundary`,
    async () => {
      const provider: LLMProvider = {
        async generate() {
          throw new LLMProviderError({
            classification,
            code: `LLM_${classification}`,
            message: `${classification} failure`,
          });
        },
      };

      await assert.rejects(
        provider.generate(
          createLLMGenerationRequest(
            validRequestInput(),
          ),
        ),
        (error: unknown) => {
          assert.ok(error instanceof LLMProviderError);
          assert.equal(
            error.classification,
            classification,
          );
          assert.equal(error.name, "LLMProviderError");
          return true;
        },
      );
    },
  );
}

test(
  "UNKNOWN_RESULT remains distinct and has no implicit retry",
  () => {
    const error = new LLMProviderError({
      classification: "UNKNOWN_RESULT",
      code: "LLM_PROVIDER_OUTCOME_UNKNOWN",
      message:
        "The provider outcome must be reconciled.",
      details: {
        reconciliationRequired: true,
      },
    });

    assert.equal(error.classification, "UNKNOWN_RESULT");
    assert.equal(error.retryAfterMs, undefined);
    assert.notEqual(error.classification, "TRANSIENT");
    assert.deepEqual(error.details, {
      reconciliationRequired: true,
    });
  },
);

test(
  "provider error details reject a raw external error object",
  () => {
    const details: Record<
      string,
      LLMProviderFailureDetailValue
    > = {};

    Object.defineProperty(details, "rawProviderError", {
      value: new Error("must not cross the boundary"),
      enumerable: true,
    });

    assert.throws(
      () =>
        new LLMProviderError({
          classification: "TRANSIENT",
          code: "LLM_PROVIDER_FAILURE",
          message: "Normalized provider failure.",
          details,
        }),
      /plain JSON-compatible values/,
    );
  },
);

test(
  "provider errors retain a valid retry delay and Error prototype",
  () => {
    const error = new LLMProviderError({
      classification: "RATE_LIMIT",
      code: "LLM_RATE_LIMITED",
      message: "The provider rate limit was reached.",
      retryAfterMs: 2_500,
    });

    assert.ok(error instanceof Error);
    assert.ok(error instanceof LLMProviderError);
    assert.equal(error.retryAfterMs, 2_500);
  },
);

for (const retryAfterMs of [-1, 1.5, Number.NaN]) {
  test(
    `provider errors reject invalid retryAfterMs ${String(retryAfterMs)}`,
    () => {
      assert.throws(
        () =>
          new LLMProviderError({
            classification: "RATE_LIMIT",
            code: "LLM_RATE_LIMITED",
            message: "Rate limited.",
            retryAfterMs,
          }),
        /retryAfterMs must be a non-negative integer/,
      );
    },
  );
}

for (const [field, value] of [
  ["code", " "],
  ["message", ""],
] as const) {
  test(`provider errors reject a blank ${field}`, () => {
    assert.throws(
      () =>
        new LLMProviderError({
          classification: "PERMANENT",
          code: field === "code" ? value : "LLM_FAILURE",
          message: field === "message" ? value : "Failure.",
        }),
      new RegExp(`failure\\.${field} must not be blank`),
    );
  });
}

test(
  "request validation rejects blank prompt fields",
  () => {
    for (const field of [
      "systemInstruction",
      "developerInstruction",
      "userInstruction",
    ] as const) {
      const input = validRequestInput();
      input.prompt[field] = " ";

      assert.throws(
        () => createLLMGenerationRequest(input),
        new RegExp(
          `prompt\\.${field} must not be blank`,
        ),
      );
    }
  },
);

test(
  "request validation rejects blank trace fields",
  () => {
    for (const field of [
      "operationName",
      "correlationId",
      "inputHash",
      "promptVersion",
    ] as const) {
      const input = validRequestInput();
      input.trace[field] = " ";

      assert.throws(
        () => createLLMGenerationRequest(input),
        new RegExp(
          `trace\\.${field} must not be blank`,
        ),
      );
    }
  },
);

test(
  "request validation rejects an invalid output schema",
  () => {
    assert.throws(
      () =>
        createLLMGenerationRequest({
          ...validRequestInput(),
          outputSchema: {
            ...outlineSchema,
            name: " ",
          },
        }),
      /outputSchema.name must not be blank/,
    );

    assert.throws(
      () =>
        createLLMGenerationRequest({
          ...validRequestInput(),
          outputSchema: {
            ...outlineSchema,
            version: 0,
          },
        }),
      /outputSchema.version must be a positive integer/,
    );
  },
);

test(
  "request validation rejects invalid limits",
  () => {
    const invalidValues = [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ];
    const fields = [
      "maxInputTokens",
      "maxOutputTokens",
      "timeoutMs",
      "attemptNumber",
      "maxAttempts",
    ] as const;

    for (const field of fields) {
      for (const value of invalidValues) {
        const input = validRequestInput();
        input.limits[field] = value;

        assert.throws(
          () => createLLMGenerationRequest(input),
          new RegExp(
            `limits\\.${field} must be a positive integer`,
          ),
        );
      }
    }

    const input = validRequestInput();
    input.limits.attemptNumber = 3;
    input.limits.maxAttempts = 2;

    assert.throws(
      () => createLLMGenerationRequest(input),
      /attemptNumber must not exceed limits.maxAttempts/,
    );
  },
);

test(
  "result validation keeps input and output usage distinct",
  () => {
    const result = createLLMGenerationResult({
      rawOutput: {
        title: "Usage outline",
        factIds: [],
      },
      outputSchema: outlineSchema,
      usage: {
        inputTokens: 500,
        outputTokens: 125,
      },
      metadata: {
        provider: "fake-local",
        model: "fake-v1",
      },
    });

    assert.equal(result.usage.inputTokens, 500);
    assert.equal(result.usage.outputTokens, 125);
    assert.equal("totalTokens" in result.usage, false);
  },
);

test(
  "factories retain only normalized contract properties",
  () => {
    const base = validRequestInput();
    const promptWithExtraProperties = {
      ...base.prompt,
      messages: [{ role: "system" }],
    };
    const traceWithExtraProperties = {
      ...base.trace,
      authorization: "not-forwarded",
    };
    const request = createLLMGenerationRequest({
      ...base,
      prompt: promptWithExtraProperties,
      trace: traceWithExtraProperties,
    });

    const usageWithExtraProperties = {
      inputTokens: 1,
      outputTokens: 2,
      totalTokens: 3,
    };
    const metadataWithExtraProperties = {
      provider: "fake-local",
      model: "fake-v1",
      headers: { request: "not-forwarded" },
    };
    const result = createLLMGenerationResult({
      rawOutput: {
        title: "Normalized outline",
        factIds: [],
      },
      outputSchema: outlineSchema,
      usage: usageWithExtraProperties,
      metadata: metadataWithExtraProperties,
    });

    assert.equal("messages" in request.prompt, false);
    assert.equal("authorization" in request.trace, false);
    assert.equal("totalTokens" in result.usage, false);
    assert.equal("headers" in result.metadata, false);
  },
);

test(
  "optional contract properties are omitted instead of set to undefined",
  () => {
    const base = validRequestInput();
    const request = createLLMGenerationRequest({
      ...base,
      prompt: {
        systemInstruction:
          base.prompt.systemInstruction,
        userInstruction: base.prompt.userInstruction,
      },
    });
    const result = createLLMGenerationResult({
      rawOutput: {
        title: "Optional fields outline",
        factIds: [],
      },
      outputSchema: outlineSchema,
      usage: {
        inputTokens: 1,
        outputTokens: 1,
      },
      metadata: {
        provider: "fake-local",
        model: "fake-v1",
      },
    });

    assert.equal(
      "developerInstruction" in request.prompt,
      false,
    );
    assert.equal(
      "providerRequestId" in result.metadata,
      false,
    );
    assert.equal(
      "jsonSchema" in request.outputSchema,
      false,
    );
  },
);

test(
  "result validation rejects invalid token usage",
  () => {
    const cases: Array<
      readonly [keyof LLMTokenUsage, number]
    > = [
      ["inputTokens", -1],
      ["inputTokens", 1.5],
      ["outputTokens", -1],
      ["outputTokens", Number.NaN],
    ];

    for (const [field, value] of cases) {
      assert.throws(
        () =>
          createLLMGenerationResult({
            rawOutput: {
              title: "Invalid usage",
              factIds: [],
            },
            outputSchema: outlineSchema,
            usage: {
              inputTokens:
                field === "inputTokens" ? value : 1,
              outputTokens:
                field === "outputTokens" ? value : 1,
            },
            metadata: {
              provider: "fake-local",
              model: "fake-v1",
            },
          }),
        new RegExp(
          `usage\\.${field} must be a non-negative integer`,
        ),
      );
    }
  },
);

test(
  "result validation rejects blank provider metadata",
  () => {
    for (const metadata of [
      { provider: " ", model: "fake-v1" },
      { provider: "fake-local", model: "" },
      {
        provider: "fake-local",
        model: "fake-v1",
        providerRequestId: " ",
      },
    ]) {
      assert.throws(
        () =>
          createLLMGenerationResult({
            rawOutput: {
              title: "Metadata outline",
              factIds: [],
            },
            outputSchema: outlineSchema,
            usage: {
              inputTokens: 1,
              outputTokens: 1,
            },
            metadata,
          }),
        /metadata\..* must not be blank/,
      );
    }
  },
);

test(
  "structured output failure is a stable validation error",
  () => {
    assert.throws(
      () =>
        createLLMGenerationResult({
          rawOutput: { title: 42 },
          outputSchema: outlineSchema,
          usage: {
            inputTokens: 10,
            outputTokens: 5,
          },
          metadata: {
            provider: "fake-local",
            model: "fake-v1",
          },
        }),
      (error: unknown) => {
        assert.ok(error instanceof LLMProviderError);
        assert.equal(error.classification, "VALIDATION");
        assert.equal(
          error.code,
          "LLM_OUTPUT_VALIDATION_FAILED",
        );
        assert.deepEqual(error.details, {
          schemaName: "script-outline",
          schemaVersion: 1,
        });
        return true;
      },
    );
  },
);

test(
  "runtime validation rejects an unsupported error classification",
  () => {
    const failure: LLMProviderFailure = {
      classification: "PERMANENT",
      code: "LLM_OTHER",
      message: "Unsupported classification.",
    };

    Object.defineProperty(failure, "classification", {
      value: "OTHER",
      enumerable: true,
    });

    assert.throws(
      () => new LLMProviderError(failure),
      /supported LLM provider error classification/,
    );
  },
);
