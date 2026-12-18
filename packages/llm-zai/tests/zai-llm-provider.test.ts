import assert from "node:assert/strict";
import {
  test,
} from "node:test";

import {
  createLLMGenerationRequest,
  LLMProviderError,
  type LLMGenerationRequest,
  type LLMStructuredOutputSchema,
} from "@mediapilot/application";

import {
  ZaiLLMProvider,
  zaiApiModel,
  zaiChatCompletionsEndpoint,
  zaiLogicalModel,
  zaiMaximumOutputTokens,
  zaiProviderName,
  type ZaiHttpTransport,
} from "../src/index.js";

interface TestOutput {
  readonly title: string;
}

const outputSchema:
  LLMStructuredOutputSchema<TestOutput> =
  Object.freeze({
    name: "test-output",
    version: 1,
    parse(value: unknown): TestOutput {
      if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        throw new Error(
          "output must be an object",
        );
      }

      const title = (
        value as Readonly<Record<string, unknown>>
      )["title"];

      if (
        typeof title !== "string" ||
        title.trim() === ""
      ) {
        throw new Error(
          "output.title must not be blank",
        );
      }

      return Object.freeze({
        title,
      });
    },
  });

function createRequest(
  options: Readonly<{
    maxOutputTokens?: number;
    timeoutMs?: number;
    developerInstruction?: string;
  }> = {},
): LLMGenerationRequest<TestOutput> {
  return createLLMGenerationRequest({
    prompt: {
      systemInstruction:
        "Return a valid JSON object.",
      ...(options.developerInstruction === undefined
        ? {}
        : {
            developerInstruction:
              options.developerInstruction,
          }),
      userInstruction:
        "Create the test output.",
    },
    outputSchema,
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens:
        options.maxOutputTokens ?? 1_024,
      timeoutMs:
        options.timeoutMs ?? 5_000,
      attemptNumber: 1,
      maxAttempts: 3,
    },
    trace: {
      operationName:
        "GenerateScriptVersion",
      correlationId:
        "correlation-test-001",
      inputHash:
        "a".repeat(64),
      promptVersion:
        "prompt-version-test-001",
    },
  });
}

function createSuccessfulEnvelope(
  content = '{"title":"Generated title"}',
): Readonly<Record<string, unknown>> {
  return {
    id: "completion-test-001",
    request_id: "request-test-001",
    model: zaiApiModel,
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content,
        },
      },
    ],
    usage: {
      prompt_tokens: 120,
      completion_tokens: 35,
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
        "content-type": "application/json",
        ...headers,
      },
    },
  );
}

function createProvider(
  transport: ZaiHttpTransport,
): ZaiLLMProvider {
  return new ZaiLLMProvider({
    apiKey: "test-secret-key",
    thinkingMode: "enabled",
    reasoningEffort: "high",
    temperature: 0.2,
    transport,
  });
}

async function captureProviderError(
  action: () => Promise<unknown>,
): Promise<LLMProviderError> {
  let captured: unknown;

  try {
    await action();
  } catch (error) {
    captured = error;
  }

  assert.ok(
    captured instanceof LLMProviderError,
    "Expected an LLMProviderError",
  );

  return captured;
}

test(
  "constructs the official GLM-5.2 request and normalizes a successful response",
  async () => {
    let capturedInput:
      | string
      | URL
      | Request
      | undefined;

    let capturedInit:
      | RequestInit
      | undefined;

    let callCount = 0;

    const transport: ZaiHttpTransport =
      async (input, init) => {
        callCount += 1;
        capturedInput = input;
        capturedInit = init;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      };

    const provider = createProvider(transport);

    const result = await provider.generate(
      createRequest({
        developerInstruction:
          "Apply the local output rules.",
      }),
    );

    assert.equal(callCount, 1);
    assert.equal(
      capturedInput,
      zaiChatCompletionsEndpoint,
    );

    assert.equal(
      capturedInit?.method,
      "POST",
    );

    const headers = new Headers(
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
    ) as Readonly<Record<string, unknown>>;

    assert.equal(
      body["model"],
      "glm-5.2",
    );

    assert.equal(
      body["stream"],
      false,
    );

    assert.equal(
      body["do_sample"],
      true,
    );

    assert.equal(
      body["max_tokens"],
      1_024,
    );

    assert.equal(
      body["temperature"],
      0.2,
    );

    assert.equal(
      body["reasoning_effort"],
      "high",
    );

    assert.deepEqual(
      body["thinking"],
      {
        type: "enabled",
        clear_thinking: true,
      },
    );

    assert.deepEqual(
      body["response_format"],
      {
        type: "json_object",
      },
    );

    assert.deepEqual(
      body["messages"],
      [
        {
          role: "system",
          content:
            "Return a valid JSON object.",
        },
        {
          role: "system",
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

    assert.match(
      String(body["request_id"]),
      /^mpf_[0-9a-f]{48}$/,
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
        title: "Generated title",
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
        provider: zaiProviderName,
        model: zaiLogicalModel,
        providerRequestId:
          "request-test-001",
      },
    );
  },
);

test(
  "does not send a reasoning effort when thinking mode is disabled",
  async () => {
    let capturedBody:
      | Readonly<Record<string, unknown>>
      | undefined;

    const provider = new ZaiLLMProvider({
      apiKey: "test-secret-key",
      thinkingMode: "disabled",
      temperature: 0,
      transport: async (_input, init) => {
        assert.equal(
          typeof init?.body,
          "string",
        );

        capturedBody = JSON.parse(
          init?.body as string,
        ) as Readonly<Record<string, unknown>>;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      },
    });

    await provider.generate(createRequest());

    assert.deepEqual(
      capturedBody?.["thinking"],
      {
        type: "disabled",
        clear_thinking: true,
      },
    );

    assert.equal(
      "reasoning_effort" in (
        capturedBody ??
        {}
      ),
      false,
    );
  },
);

test(
  "rejects unsafe or contradictory configuration",
  () => {
    assert.throws(
      () =>
        new ZaiLLMProvider({
          apiKey: " secret ",
          thinkingMode: "enabled",
          temperature: 0.2,
        }),
      /apiKey must not contain leading or trailing whitespace/,
    );

    assert.throws(
      () =>
        new ZaiLLMProvider({
          apiKey: "secret",
          thinkingMode: "disabled",
          reasoningEffort: "high",
          temperature: 0.2,
        }),
      /reasoningEffort must be omitted/,
    );

    assert.throws(
      () =>
        new ZaiLLMProvider({
          apiKey: "secret",
          thinkingMode: "enabled",
          temperature: 1.1,
        }),
      /temperature must be a finite number between 0 and 1/,
    );

    assert.throws(
      () =>
        new ZaiLLMProvider({
          apiKey: "secret",
          thinkingMode: "enabled",
          temperature: 0.2,
          endpoint:
            "http://api.z.ai/api/paas/v4/chat/completions",
        }),
      /endpoint must use HTTPS/,
    );

    assert.throws(
      () =>
        new ZaiLLMProvider({
          apiKey: "secret",
          thinkingMode: "enabled",
          temperature: 0.2,
          endpoint:
            "https://example.com/api/paas/v4/chat/completions",
        }),
      /endpoint host is not allowlisted/,
    );
  },
);

test(
  "maps HTTP failures to the stable application taxonomy",
  async (context) => {
    const cases = [
      {
        status: 401,
        classification: "AUTH",
        code: "ZAI_AUTH_FAILED",
      },
      {
        status: 403,
        classification: "AUTH",
        code: "ZAI_AUTH_FAILED",
      },
      {
        status: 400,
        classification: "VALIDATION",
        code: "ZAI_REQUEST_REJECTED",
      },
      {
        status: 422,
        classification: "VALIDATION",
        code: "ZAI_REQUEST_REJECTED",
      },
      {
        status: 429,
        classification: "RATE_LIMIT",
        code: "ZAI_RATE_LIMITED",
        retryAfterMs: 2_000,
      },
      {
        status: 503,
        classification: "TRANSIENT",
        code: "ZAI_SERVICE_UNAVAILABLE",
      },
      {
        status: 404,
        classification: "PERMANENT",
        code: "ZAI_HTTP_ERROR",
      },
    ] as const;

    for (const testCase of cases) {
      await context.test(
        `maps HTTP ${testCase.status}`,
        async () => {
          const provider = createProvider(
            async () =>
              jsonResponse(
                {
                  code:
                    `HTTP_${testCase.status}`,
                  message:
                    "test-secret-key must not leak",
                },
                testCase.status,
                testCase.status === 429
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
            testCase.classification,
          );

          assert.equal(
            error.code,
            testCase.code,
          );

          if (
            "retryAfterMs" in testCase
          ) {
            assert.equal(
              error.retryAfterMs,
              testCase.retryAfterMs,
            );
          }

          assert.equal(
            error.message.includes(
              "test-secret-key",
            ),
            false,
          );

          assert.equal(
            JSON.stringify(
              error.details,
            ).includes(
              "test-secret-key",
            ),
            false,
          );
        },
      );
    }
  },
);

test(
  "classifies an uncertain network failure without retrying",
  async () => {
    let callCount = 0;

    const provider = createProvider(
      async () => {
        callCount += 1;
        throw new Error(
          "socket disconnected",
        );
      },
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest(),
          ),
      );

    assert.equal(callCount, 1);
    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );
    assert.equal(
      error.code,
      "ZAI_NETWORK_ERROR",
    );
  },
);

test(
  "aborts a timed-out request and reports an unknown external result",
  async () => {
    let callCount = 0;
    let observedAbort = false;

    const provider = createProvider(
      async (_input, init) => {
        callCount += 1;

        return await new Promise<Response>(
          (_resolve, reject) => {
            const signal = init?.signal;

            assert.ok(
              signal instanceof AbortSignal,
            );

            signal.addEventListener(
              "abort",
              () => {
                observedAbort = true;

                const abortError =
                  new Error("aborted");

                abortError.name =
                  "AbortError";

                reject(abortError);
              },
              {
                once: true,
              },
            );
          },
        );
      },
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest({
              timeoutMs: 10,
            }),
          ),
      );

    assert.equal(callCount, 1);
    assert.equal(observedAbort, true);
    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );
    assert.equal(
      error.code,
      "ZAI_REQUEST_TIMEOUT",
    );
  },
);

test(
  "rejects a response that exceeds the configured byte limit",
  async () => {
    const provider = new ZaiLLMProvider({
      apiKey: "test-secret-key",
      thinkingMode: "enabled",
      temperature: 0.2,
      maximumResponseBytes: 1_024,
      transport: async () =>
        new Response(
          "x".repeat(2_048),
          {
            status: 200,
            headers: {
              "content-length": "2048",
              "content-type":
                "application/json",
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
      error.classification,
      "UNKNOWN_RESULT",
    );
    assert.equal(
      error.code,
      "ZAI_RESPONSE_TOO_LARGE",
    );
  },
);

test(
  "rejects an invalid JSON response envelope",
  async () => {
    const provider = createProvider(
      async () =>
        new Response(
          "{not-json",
          {
            status: 200,
            headers: {
              "content-type":
                "application/json",
            },
          },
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
      "UNKNOWN_RESULT",
    );
    assert.equal(
      error.code,
      "ZAI_RESPONSE_JSON_INVALID",
    );
  },
);

test(
  "rejects a model identity different from glm-5.2",
  async () => {
    const provider = createProvider(
      async () =>
        jsonResponse({
          ...createSuccessfulEnvelope(),
          model: "glm-5.1",
        }),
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
      "ZAI_MODEL_MISMATCH",
    );
  },
);

test(
  "rejects missing or unreliable token usage",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      usage: {
        prompt_tokens: 120,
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
      "ZAI_USAGE_INVALID",
    );
  },
);

test(
  "turns invalid generated JSON into the repairable local validation error",
  async () => {
    const provider = createProvider(
      async () =>
        jsonResponse(
          createSuccessfulEnvelope(
            "not valid JSON",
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
  },
);

test(
  "turns a truncated completion into the repairable local validation error",
  async () => {
    const envelope = {
      ...createSuccessfulEnvelope(),
      choices: [
        {
          index: 0,
          finish_reason: "length",
          message: {
            role: "assistant",
            content:
              '{"title":"incomplete',
          },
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
      "VALIDATION",
    );
    assert.equal(
      error.code,
      "LLM_OUTPUT_VALIDATION_FAILED",
    );
  },
);

test(
  "rejects output token limits above the official GLM-5.2 bound before transport",
  async () => {
    let callCount = 0;

    const provider = createProvider(
      async () => {
        callCount += 1;

        return jsonResponse(
          createSuccessfulEnvelope(),
        );
      },
    );

    const error =
      await captureProviderError(
        () =>
          provider.generate(
            createRequest({
              maxOutputTokens:
                zaiMaximumOutputTokens + 1,
            }),
          ),
      );

    assert.equal(callCount, 0);
    assert.equal(
      error.classification,
      "VALIDATION",
    );
    assert.equal(
      error.code,
      "ZAI_OUTPUT_TOKEN_LIMIT_EXCEEDED",
    );
  },
);