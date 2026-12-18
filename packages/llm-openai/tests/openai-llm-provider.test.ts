import assert from "node:assert/strict";
import test from "node:test";

import {
  createLLMGenerationRequest,
  LLMProviderError,
  type LLMStructuredOutputSchema,
} from "@mediapilot/application";

import {
  createOpenAIJsonSchemaName,
  deriveOpenAIJsonSchema,
  OpenAILLMProvider,
  openAIApiModel,
  openAILogicalModel,
  openAIMaximumOutputTokens,
  openAIProviderName,
  openAIResponsesEndpoint,
  type OpenAIHttpTransport,
} from "../src/index.js";

type JsonObject =
  Readonly<Record<string, unknown>>;

const providerNeutralJsonSchema =
  Object.freeze({
    $schema:
      "https://json-schema.org/draft/2020-12/schema",
    $id:
      "mediapilot://transport/test-json-object/v1",
    $comment:
      "Provider-neutral metadata",
    type: "object",
    additionalProperties: false,
    required: Object.freeze([
      "title",
      "items",
    ]),
    properties: Object.freeze({
      title: Object.freeze({
        type: "string",
        minLength: 1,
      }),
      items: Object.freeze({
        type: "array",
        minItems: 1,
        items: Object.freeze({
          $id:
            "mediapilot://transport/test-json-object/item/v1",
          type: "object",
          additionalProperties: false,
          required: Object.freeze([
            "value",
          ]),
          properties: Object.freeze({
            value: Object.freeze({
              type: "integer",
              minimum: 1,
            }),
          }),
        }),
      }),
    }),
  });

const objectSchema:
  LLMStructuredOutputSchema<JsonObject> = {
    name:
      "mediapilot://transport/test-json-object/v1",
    version: 1,
    jsonSchema:
      providerNeutralJsonSchema,
    parse(value: unknown): JsonObject {
      if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        throw new Error(
          "Expected a JSON object",
        );
      }

      return value as JsonObject;
    },
  };

function createRequest(
  maxOutputTokens = 2_000,
  timeoutMs = 30_000,
) {
  return createLLMGenerationRequest({
    prompt: {
      systemInstruction:
        "Return a valid JSON object.",
      developerInstruction:
        "Apply the local output rules.",
      userInstruction:
        "Create the test output.",
    },
    outputSchema:
      objectSchema,
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens,
      timeoutMs,
      attemptNumber: 1,
      maxAttempts: 3,
    },
    trace: {
      operationName:
        "script.generate-version",
      correlationId:
        "91000000-0000-4000-8000-000000000001",
      inputHash:
        "input-hash-1",
      promptVersion:
        "script.v1",
    },
  });
}

function createSuccessfulEnvelope(
  text =
    '{"title":"Generated title"}',
): Readonly<Record<string, unknown>> {
  return {
    id: "resp_test_001",
    object: "response",
    status: "completed",
    model: openAIApiModel,
    output: [
      {
        id: "msg_test_001",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text,
            annotations: [],
          },
        ],
      },
    ],
    usage: {
      input_tokens: 120,
      output_tokens: 35,
      total_tokens: 155,
    },
  };
}

function jsonResponse(
  value: unknown,
  status = 200,
  headers:
    Readonly<Record<string, string>> = {},
): Response {
  return new Response(
    JSON.stringify(value),
    {
      status,
      headers: {
        "content-type":
          "application/json",
        ...headers,
      },
    },
  );
}

function createProvider(
  transport: OpenAIHttpTransport,
): OpenAILLMProvider {
  return new OpenAILLMProvider({
    apiKey: "test-secret-key",
    reasoningEffort: "none",
    textVerbosity: "high",
    transport,
  });
}

async function captureProviderError(
  action: () => Promise<unknown>,
): Promise<LLMProviderError> {
  let captured: unknown;

  try {
    await action();
  }
  catch (error) {
    captured = error;
  }

  assert.ok(
    captured instanceof LLMProviderError,
    "Expected an LLMProviderError",
  );

  return captured;
}

test(
  "constructs the GPT-5.6 Luna Responses request and normalizes success",
  async () => {
    let capturedInput:
      | string
      | URL
      | Request
      | undefined;

    let capturedInit:
      | RequestInit
      | undefined;

    const provider = createProvider(
      async (input, init) => {
        capturedInput = input;
        capturedInit = init;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      },
    );

    const result =
      await provider.generate(
        createRequest(),
      );

    assert.equal(
      capturedInput,
      openAIResponsesEndpoint,
    );

    assert.equal(
      capturedInit?.method,
      "POST",
    );

    const headers =
      new Headers(
        capturedInit?.headers,
      );

    assert.equal(
      headers.get("authorization"),
      "Bearer test-secret-key",
    );

    assert.equal(
      headers.get("content-type"),
      "application/json",
    );

    assert.equal(
      typeof capturedInit?.body,
      "string",
    );

    const body = JSON.parse(
      capturedInit?.body as string,
    ) as Readonly<
      Record<string, unknown>
    >;

    assert.equal(
      body["model"],
      openAIApiModel,
    );

    assert.equal(
      body["store"],
      false,
    );

    assert.equal(
      body["max_output_tokens"],
      2_000,
    );

    assert.deepEqual(
      body["reasoning"],
      {
        effort: "none",
      },
    );

    assert.deepEqual(
      body["text"],
      {
        verbosity: "high",
        format: {
          type: "json_schema",
          name:
            "mediapilot_transport_test_json_object_v1",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            required: [
              "title",
              "items",
            ],
            properties: {
              title: {
                type: "string",
                minLength: 1,
              },
              items: {
                type: "array",
                minItems: 1,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: [
                    "value",
                  ],
                  properties: {
                    value: {
                      type: "integer",
                      minimum: 1,
                    },
                  },
                },
              },
            },
          },
        },
      },
    );

    assert.equal(
      providerNeutralJsonSchema["$id"],
      "mediapilot://transport/test-json-object/v1",
    );
    assert.equal(
      providerNeutralJsonSchema["$schema"],
      "https://json-schema.org/draft/2020-12/schema",
    );
    assert.equal(
      providerNeutralJsonSchema.properties
        .items.items["$id"],
      "mediapilot://transport/test-json-object/item/v1",
    );

    assert.deepEqual(
      body["input"],
      [
        {
          role: "system",
          content:
            "Return a valid JSON object.",
        },
        {
          role: "developer",
          content:
            "Apply the local output rules.",
        },
        {
          role: "user",
          content:
            "Create the test output.",
        },
      ],
    );

    assert.equal(
      JSON.stringify(body).includes(
        "test-secret-key",
      ),
      false,
    );

    assert.deepEqual(
      result.output,
      {
        title:
          "Generated title",
      },
    );

    assert.deepEqual(
      result.usage,
      {
        inputTokens: 120,
        outputTokens: 35,
      },
    );

    assert.deepEqual(
      result.metadata,
      {
        provider:
          openAIProviderName,
        model:
          openAILogicalModel,
        providerRequestId:
          "resp_test_001",
      },
    );
  },
);

test(
  "derives a deterministic name and rejects unsupported schema composition",
  () => {
    assert.equal(
      createOpenAIJsonSchemaName(objectSchema),
      "mediapilot_transport_test_json_object_v1",
    );

    const boundedName =
      createOpenAIJsonSchemaName({
        name: "É".repeat(200),
        version:
          Number.MAX_SAFE_INTEGER,
      });

    assert.equal(boundedName.length, 64);
    assert.match(
      boundedName,
      /^[a-z0-9_]+$/u,
    );
    assert.equal(
      boundedName,
      createOpenAIJsonSchemaName({
        name: "É".repeat(200),
        version:
          Number.MAX_SAFE_INTEGER,
      }),
    );

    assert.throws(
      () =>
        createOpenAIJsonSchemaName({
          name: "test",
          version:
            Number.MAX_SAFE_INTEGER + 1,
        }),
      (error: unknown) =>
        error instanceof LLMProviderError &&
        error.classification === "VALIDATION" &&
        error.code ===
          "OPENAI_JSON_SCHEMA_INVALID",
    );

    assert.throws(
      () =>
        deriveOpenAIJsonSchema({
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
          allOf: [],
        }),
      (error: unknown) =>
        error instanceof LLMProviderError &&
        error.classification === "VALIDATION" &&
        error.code ===
          "OPENAI_JSON_SCHEMA_UNSUPPORTED",
    );
  },
);

test(
  "requires a strict JSON Schema before calling the transport",
  async () => {
    const cases: readonly [
      LLMStructuredOutputSchema<JsonObject>,
      string,
    ][] = [
      [
        {
          name: objectSchema.name,
          version: objectSchema.version,
          parse: objectSchema.parse,
        },
        "OPENAI_JSON_SCHEMA_REQUIRED",
      ],
      [
        {
          ...objectSchema,
          jsonSchema: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        "OPENAI_JSON_SCHEMA_NOT_STRICT",
      ],
      [
        {
          ...objectSchema,
          jsonSchema: {
            type: "object",
            properties: {
              title: {
                type: "string",
              },
            },
            required: [],
            additionalProperties: false,
          },
        },
        "OPENAI_JSON_SCHEMA_NOT_STRICT",
      ],
      [
        {
          ...objectSchema,
          jsonSchema: {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
            allOf: [],
          },
        },
        "OPENAI_JSON_SCHEMA_UNSUPPORTED",
      ],
      [
        {
          ...objectSchema,
          version:
            Number.MAX_SAFE_INTEGER + 1,
        },
        "OPENAI_JSON_SCHEMA_INVALID",
      ],
    ];

    for (const [outputSchema, code] of cases) {
      let transportCalled = false;

      const provider = createProvider(
        async () => {
          transportCalled = true;

          return jsonResponse(
            createSuccessfulEnvelope(),
          );
        },
      );

      const request =
        createLLMGenerationRequest({
          ...createRequest(),
          outputSchema,
        });

      const error =
        await captureProviderError(
          () => provider.generate(request),
        );

      assert.equal(
        error.classification,
        "VALIDATION",
      );
      assert.equal(error.code, code);
      assert.equal(transportCalled, false);
    }
  },
);

test(
  "preserves provider response properties without sanitizing them",
  async () => {
    const provider = createProvider(
      async () =>
        jsonResponse(
          createSuccessfulEnvelope(
            JSON.stringify({
              title: "Generated title",
              $id: "PROVIDER_OUTPUT_ID",
              $schema:
                "PROVIDER_OUTPUT_SCHEMA",
              $comment:
                "PROVIDER_OUTPUT_COMMENT",
            }),
          ),
        ),
    );

    const result =
      await provider.generate(
        createRequest(),
      );

    assert.deepEqual(
      result.output,
      {
        title: "Generated title",
        $id: "PROVIDER_OUTPUT_ID",
        $schema:
          "PROVIDER_OUTPUT_SCHEMA",
        $comment:
          "PROVIDER_OUTPUT_COMMENT",
      },
    );
  },
);

test(
  "omits the developer message when absent",
  async () => {
    let capturedBody:
      | Readonly<Record<string, unknown>>
      | undefined;

    const provider = createProvider(
      async (_input, init) => {
        capturedBody = JSON.parse(
          init?.body as string,
        ) as Readonly<
          Record<string, unknown>
        >;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      },
    );

    const request =
      createLLMGenerationRequest({
        ...createRequest(),
        prompt: {
          systemInstruction:
            "Return JSON.",
          userInstruction:
            "Create JSON.",
        },
      });

    await provider.generate(request);

    assert.deepEqual(
      capturedBody?.["input"],
      [
        {
          role: "system",
          content:
            "Return JSON.",
        },
        {
          role: "user",
          content:
            "Create JSON.",
        },
      ],
    );
  },
);

test(
  "rejects unsafe configuration",
  () => {
    assert.throws(
      () =>
        new OpenAILLMProvider({
          apiKey: " secret ",
          reasoningEffort: "none",
          textVerbosity: "high",
        }),
      /apiKey must not contain leading or trailing whitespace/u,
    );

    assert.throws(
      () =>
        new OpenAILLMProvider({
          apiKey: "secret",
          reasoningEffort: "none",
          textVerbosity: "high",
          endpoint:
            "http://api.openai.com/v1/responses",
        }),
      /endpoint must use HTTPS/u,
    );

    assert.throws(
      () =>
        new OpenAILLMProvider({
          apiKey: "secret",
          reasoningEffort: "none",
          textVerbosity: "high",
          endpoint:
            "https://example.com/v1/responses",
        }),
      /endpoint host is not allowlisted/u,
    );

    assert.throws(
      () =>
        new OpenAILLMProvider({
          apiKey: "secret",
          reasoningEffort: "none",
          textVerbosity: "high",
          endpoint:
            "https://api.openai.com/v1/chat/completions",
        }),
      /endpoint path must be \/v1\/responses/u,
    );
  },
);

const httpCases = [
  {
    status: 401,
    classification: "AUTH",
    code: "OPENAI_AUTH_FAILED",
  },
  {
    status: 400,
    classification: "VALIDATION",
    code: "OPENAI_REQUEST_REJECTED",
  },
  {
    status: 429,
    classification: "RATE_LIMIT",
    code: "OPENAI_RATE_LIMITED",
  },
  {
    status: 500,
    classification: "TRANSIENT",
    code: "OPENAI_SERVICE_UNAVAILABLE",
  },
  {
    status: 404,
    classification: "PERMANENT",
    code: "OPENAI_HTTP_ERROR",
  },
] as const;

for (const scenario of httpCases) {
  test(
    `maps HTTP ${scenario.status} to the stable taxonomy`,
    async () => {
      const provider = createProvider(
        async () =>
          jsonResponse(
            {
              error: {
                message:
                  "RAW_PROVIDER_ERROR",
              },
            },
            scenario.status,
            scenario.status === 429
              ? {
                  "retry-after": "2",
                }
              : {},
          ),
      );

      const error =
        await captureProviderError(
          () =>
            provider.generate(
              createRequest(),
            ),
        );

      assert.equal(
        error.classification,
        scenario.classification,
      );

      assert.equal(
        error.code,
        scenario.code,
      );

      assert.doesNotMatch(
        JSON.stringify(
          error.details,
        ),
        /RAW_PROVIDER_ERROR/u,
      );

      if (scenario.status === 429) {
        assert.equal(
          error.retryAfterMs,
          2_000,
        );
      }
    },
  );
}

test(
  "maps timeout to UNKNOWN_RESULT",
  async () => {
    const provider =
      createProvider(
        async () =>
          new Promise<Response>(
            () => undefined,
          ),
      );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(
              2_000,
              5,
            ),
          ),
      );

    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );

    assert.equal(
      error.code,
      "OPENAI_REQUEST_TIMEOUT",
    );
  },
);

test(
  "rejects a response above the byte limit",
  async () => {
    const provider =
      new OpenAILLMProvider({
        apiKey:
          "test-secret-key",
        reasoningEffort:
          "none",
        textVerbosity:
          "high",
        maximumResponseBytes:
          1_024,
        transport:
          async () =>
            new Response(
              "x".repeat(2_048),
              {
                status: 200,
                headers: {
                  "content-length":
                    "2048",
                },
              },
            ),
      });

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.code,
      "OPENAI_RESPONSE_TOO_LARGE",
    );
  },
);

test(
  "rejects missing token usage",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      usage: {
        input_tokens: 120,
      },
    };

    const provider = createProvider(
      async () =>
        jsonResponse(envelope),
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );

    assert.equal(
      error.code,
      "OPENAI_USAGE_INVALID",
    );
  },
);

test(
  "turns invalid generated JSON into a repairable validation error",
  async () => {
    const provider = createProvider(
      async () =>
        jsonResponse(
          createSuccessfulEnvelope(
            "RAW_INVALID_OUTPUT_SENTINEL",
          ),
        ),
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.classification,
      "VALIDATION",
    );

    assert.equal(
      error.code,
      "LLM_OUTPUT_VALIDATION_FAILED",
    );

    const safeErrorText =
      `${error.message} ${JSON.stringify(error.details)}`;

    assert.doesNotMatch(
      safeErrorText,
      /RAW_INVALID_OUTPUT_SENTINEL|test-secret-key|Return a valid JSON object|Provider-neutral metadata/u,
    );
  },
);

test(
  "turns max output truncation into a repairable validation error",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      status: "incomplete",
      incomplete_details: {
        reason:
          "max_output_tokens",
      },
    };

    const provider = createProvider(
      async () =>
        jsonResponse(envelope),
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.classification,
      "VALIDATION",
    );

    assert.equal(
      error.code,
      "LLM_OUTPUT_VALIDATION_FAILED",
    );
  },
);

test(
  "maps an explicit refusal to permanent failure",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      output: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "refusal",
              refusal:
                "RAW_REFUSAL_TEXT",
            },
          ],
        },
      ],
    };

    const provider = createProvider(
      async () =>
        jsonResponse(envelope),
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.classification,
      "PERMANENT",
    );

    assert.equal(
      error.code,
      "OPENAI_CONTENT_REFUSED",
    );

    assert.equal(
      error.details,
      undefined,
    );

    assert.doesNotMatch(
      error.message,
      /RAW_REFUSAL_TEXT/u,
    );
  },
);

test(
  "rejects a model mismatch",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      model: "gpt-5.6-terra",
    };

    const provider = createProvider(
      async () =>
        jsonResponse(envelope),
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );

    assert.equal(
      error.code,
      "OPENAI_MODEL_MISMATCH",
    );
  },
);

test(
  "rejects output limits above the Luna maximum before transport",
  async () => {
    let transportCalled = false;

    const provider = createProvider(
      async () => {
        transportCalled = true;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      },
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(
              openAIMaximumOutputTokens +
                1,
            ),
          ),
      );

    assert.equal(
      error.classification,
      "VALIDATION",
    );

    assert.equal(
      error.code,
      "OPENAI_OUTPUT_TOKEN_LIMIT_EXCEEDED",
    );

    assert.equal(
      transportCalled,
      false,
    );
  },
);

test("readiness authenticates with a bounded model lookup and never generates", async () => {
  let observed: Readonly<{ url: string; method: string | undefined; authorization: string | null }> | null = null;
  const provider = createProvider(async (input, init) => {
    observed = {
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    return jsonResponse({ id: openAIApiModel, object: "model", created: 1, owned_by: "openai" });
  });
  await provider.checkReadiness(1_000);
  assert.deepEqual(observed, {
    url: `https://api.openai.com/v1/models/${openAIApiModel}`,
    method: "GET",
    authorization: "Bearer test-secret-key",
  });
});

test("readiness rejects unusable OpenAI authority and a divergent model", async () => {
  const unauthorized = createProvider(async () => jsonResponse({ error: {} }, 401));
  const authError = await captureProviderError(() => unauthorized.checkReadiness());
  assert.equal(authError.code, "OPENAI_AUTH_FAILED");

  const divergent = createProvider(async () => jsonResponse({ id: "foreign-model", object: "model" }));
  const modelError = await captureProviderError(() => divergent.checkReadiness());
  assert.equal(modelError.code, "OPENAI_READINESS_MODEL_MISMATCH");
});
