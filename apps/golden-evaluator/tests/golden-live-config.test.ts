import assert from "node:assert/strict";
import { test } from "node:test";

import {
  loadGoldenLiveConfig,
} from "../src/index.js";

const sharedEnvironment = {
  MEDIAPILOT_GOLDEN_LIVE: "1",
  DATABASE_URL:
    "postgresql://test:test@localhost:55432/test",
} as const;

const validZaiEnvironment = {
  ...sharedEnvironment,
  MEDIAPILOT_GOLDEN_PROVIDER: "ZAI",
  ZAI_API_KEY: "zai-test-secret",
  ZAI_API_ENDPOINT:
    "https://api.z.ai/api/paas/v4/chat/completions",
  MEDIAPILOT_ZAI_PRICING_VERSION:
    "zai-glm-5.2-test-v1",
  MEDIAPILOT_ZAI_PRICING_CURRENCY: "USD",
  MEDIAPILOT_ZAI_PRICING_EFFECTIVE_FROM:
    "2026-07-24T00:00:00.000Z",
  MEDIAPILOT_ZAI_INPUT_PRICE_MINOR_PER_MILLION_TOKENS:
    "100",
  MEDIAPILOT_ZAI_OUTPUT_PRICE_MINOR_PER_MILLION_TOKENS:
    "200",
} as const;

const validOpenAIEnvironment = {
  ...sharedEnvironment,
  MEDIAPILOT_GOLDEN_PROVIDER: "OPENAI",
  OPENAI_API_KEY: "openai-test-secret",
  OPENAI_API_ENDPOINT:
    "https://api.openai.com/v1/responses",
  MEDIAPILOT_OPENAI_PRICING_VERSION:
    "openai-gpt-5.6-luna-test-v1",
  MEDIAPILOT_OPENAI_PRICING_CURRENCY: "USD",
  MEDIAPILOT_OPENAI_PRICING_EFFECTIVE_FROM:
    "2026-07-27T00:00:00.000Z",
  MEDIAPILOT_OPENAI_INPUT_PRICE_MINOR_PER_MILLION_TOKENS:
    "300",
  MEDIAPILOT_OPENAI_OUTPUT_PRICE_MINOR_PER_MILLION_TOKENS:
    "600",
} as const;

test(
  "refuses live execution without explicit opt-in",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validZaiEnvironment,
          MEDIAPILOT_GOLDEN_LIVE: "0",
        }),
      /MEDIAPILOT_GOLDEN_LIVE=1/u,
    );
  },
);

test(
  "requires an explicit provider selector",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...sharedEnvironment,
        }),
      /MEDIAPILOT_GOLDEN_PROVIDER/u,
    );
  },
);

test(
  "rejects an unsupported provider selector",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validZaiEnvironment,
          MEDIAPILOT_GOLDEN_PROVIDER:
            "OTHER",
        }),
      /must be ZAI or OPENAI/u,
    );
  },
);

test(
  "loads the selected ZAI identity, pricing and limits",
  () => {
    const config =
      loadGoldenLiveConfig({
        ...validZaiEnvironment,
        MEDIAPILOT_GOLDEN_LIVE_TIMEOUT_MS:
          "45000",
        MEDIAPILOT_GOLDEN_MAX_OUTPUT_TOKENS:
          "3000",
      });

    assert.equal(config.provider, "ZAI");
    assert.equal(
      config.apiKey,
      "zai-test-secret",
    );
    assert.equal(
      config.endpoint,
      validZaiEnvironment.ZAI_API_ENDPOINT,
    );
    assert.equal(config.timeoutMs, 45_000);
    assert.equal(config.maxOutputTokens, 3_000);

    assert.deepEqual(
      config.pricingPolicy,
      {
        version: 1,
        pricingVersion:
          "zai-glm-5.2-test-v1",
        provider: "Z.AI",
        model: "GLM 5.2",
        currency: "USD",
        effectiveFrom:
          "2026-07-24T00:00:00.000Z",
        inputPriceMinorPerMillionTokens:
          100,
        outputPriceMinorPerMillionTokens:
          200,
        rounding:
          "CEIL_TOTAL_TO_MINOR",
      },
    );
  },
);

test(
  "loads the selected OpenAI Luna identity and pricing",
  () => {
    const config =
      loadGoldenLiveConfig(
        validOpenAIEnvironment,
      );

    assert.equal(
      config.provider,
      "OPENAI",
    );

    assert.equal(
      config.apiKey,
      "openai-test-secret",
    );

    assert.equal(
      config.endpoint,
      validOpenAIEnvironment
        .OPENAI_API_ENDPOINT,
    );

    assert.deepEqual(
      config.pricingPolicy,
      {
        version: 1,
        pricingVersion:
          "openai-gpt-5.6-luna-test-v1",
        provider: "OpenAI",
        model: "GPT-5.6 Luna",
        currency: "USD",
        effectiveFrom:
          "2026-07-27T00:00:00.000Z",
        inputPriceMinorPerMillionTokens:
          300,
        outputPriceMinorPerMillionTokens:
          600,
        rounding:
          "CEIL_TOTAL_TO_MINOR",
      },
    );
  },
);

test(
  "requires the selected provider API key",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validOpenAIEnvironment,
          OPENAI_API_KEY: undefined,
          ZAI_API_KEY:
            "irrelevant-zai-key",
        }),
      /OPENAI_API_KEY is required/u,
    );
  },
);

test(
  "requires both selected provider token prices",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validOpenAIEnvironment,
          MEDIAPILOT_OPENAI_OUTPUT_PRICE_MINOR_PER_MILLION_TOKENS:
            undefined,
        }),
      /MEDIAPILOT_OPENAI_OUTPUT_PRICE_MINOR/u,
    );
  },
);

test(
  "rejects a non-canonical selected pricing timestamp",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validOpenAIEnvironment,
          MEDIAPILOT_OPENAI_PRICING_EFFECTIVE_FROM:
            "2026-07-27",
        }),
      /canonical ISO timestamp/u,
    );
  },
);

test(
  "rejects an insecure selected provider endpoint",
  () => {
    assert.throws(
      () =>
        loadGoldenLiveConfig({
          ...validOpenAIEnvironment,
          OPENAI_API_ENDPOINT:
            "http://api.openai.com/v1/responses",
        }),
      /OPENAI_API_ENDPOINT must use HTTPS/u,
    );
  },
);
