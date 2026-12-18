import assert from "node:assert/strict";
import {
  test,
} from "node:test";

import {
  createLLMGenerationRequest,
  type LLMStructuredOutputSchema,
} from "@mediapilot/application";

import {
  ZaiLLMProvider,
  zaiLogicalModel,
  zaiProviderName,
} from "../src/index.js";

interface LiveSmokeOutput {
  readonly status: "ok";
}

const liveSmokeEnabled =
  process.env["MEDIAPILOT_ZAI_LIVE_SMOKE"] === "1";

const liveOutputSchema:
  LLMStructuredOutputSchema<LiveSmokeOutput> =
  Object.freeze({
    name: "zai-live-smoke-output",
    version: 1,

    parse(value: unknown): LiveSmokeOutput {
      if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        throw new Error(
          "live smoke output must be an object",
        );
      }

      const status = (
        value as Readonly<Record<string, unknown>>
      )["status"];

      if (status !== "ok") {
        throw new Error(
          "live smoke output.status must be ok",
        );
      }

      return Object.freeze({
        status: "ok",
      });
    },
  });

function requiredEnvironment(
  name: string,
): string {
  const value = process.env[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `${name} is required when the live Z.AI smoke test is enabled`,
    );
  }

  return value;
}

function optionalEndpoint():
string | undefined {
  const value =
    process.env["ZAI_API_ENDPOINT"];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return undefined;
  }

  return value;
}

function liveTimeoutMs(): number {
  const rawValue =
    process.env[
      "MEDIAPILOT_ZAI_LIVE_TIMEOUT_MS"
    ];

  if (rawValue === undefined) {
    return 20_000;
  }

  const value = Number(rawValue);

  if (
    !Number.isInteger(value) ||
    value < 1_000 ||
    value > 60_000
  ) {
    throw new Error(
      "MEDIAPILOT_ZAI_LIVE_TIMEOUT_MS must be an integer between 1000 and 60000",
    );
  }

  return value;
}

test(
  "performs an opt-in bounded live GLM-5.2 structured-output smoke test",
  {
    skip: !liveSmokeEnabled,
    timeout: 65_000,
  },
  async () => {
    const endpoint = optionalEndpoint();

    const provider = new ZaiLLMProvider({
      apiKey: requiredEnvironment(
        "ZAI_API_KEY",
      ),
      thinkingMode: "disabled",
      temperature: 0,
      ...(endpoint === undefined
        ? {}
        : {
            endpoint,
          }),
    });

    const result = await provider.generate(
      createLLMGenerationRequest({
        prompt: {
          systemInstruction:
            "Return only valid JSON. Do not add markdown or explanatory text.",
          userInstruction:
            'Return exactly this JSON object: {"status":"ok"}',
        },
        outputSchema: liveOutputSchema,
        limits: {
          maxInputTokens: 1_024,
          maxOutputTokens: 64,
          timeoutMs: liveTimeoutMs(),
          attemptNumber: 1,
          maxAttempts: 1,
        },
        trace: {
          operationName:
            "ZaiLiveSmokeTest",
          correlationId:
            "zai-live-smoke-v1",
          inputHash:
            "0".repeat(64),
          promptVersion:
            "zai-live-smoke-v1",
        },
      }),
    );

    assert.deepEqual(
      result.output,
      {
        status: "ok",
      },
    );

    assert.equal(
      result.metadata.provider,
      zaiProviderName,
    );

    assert.equal(
      result.metadata.model,
      zaiLogicalModel,
    );

    assert.equal(
      Number.isSafeInteger(
        result.usage.inputTokens,
      ),
      true,
    );

    assert.equal(
      Number.isSafeInteger(
        result.usage.outputTokens,
      ),
      true,
    );

    assert.ok(
      result.usage.inputTokens >= 0,
    );

    assert.ok(
      result.usage.outputTokens >= 0,
    );
  },
);