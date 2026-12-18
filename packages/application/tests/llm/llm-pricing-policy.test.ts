import assert from "node:assert/strict";
import test from "node:test";

import {
  LLMPricingPolicyError,
  assertLLMPricingPolicyV1,
  calculateLLMTokenCost,
  llmPricingPolicyInvalidCode,
  llmPricingPolicyMismatchCode,
  type LLMPricingPolicyV1,
} from "../../src/llm/llm-pricing-policy.js";

function policy(
  overrides: Partial<LLMPricingPolicyV1> = {},
): LLMPricingPolicyV1 {
  return {
    version: 1,
    pricingVersion: "test-glm-v1",
    provider: "Z.AI",
    model: "GLM 5.2",
    currency: "USD",
    effectiveFrom: "2026-07-23T00:00:00.000Z",
    inputPriceMinorPerMillionTokens: 10,
    outputPriceMinorPerMillionTokens: 20,
    rounding: "CEIL_TOTAL_TO_MINOR",
    ...overrides,
  };
}

test(
  "calculates input and output cost with one final ceiling",
  () => {
    const result = calculateLLMTokenCost({
      provider: "Z.AI",
      model: "GLM 5.2",
      inputTokens: 500_000,
      outputTokens: 250_000,
      policy: policy(),
    });

    assert.deepEqual(result, {
      amountMinor: 10,
      currency: "USD",
      quantityTokens: 750_000,
      unit: "TOKEN",
      pricingVersion: "test-glm-v1",
    });

    assert.equal(Object.isFrozen(result), true);
  },
);

test(
  "rounds a positive sub-minor total upward",
  () => {
    const result = calculateLLMTokenCost({
      provider: "Z.AI",
      model: "GLM 5.2",
      inputTokens: 1,
      outputTokens: 0,
      policy: policy(),
    });

    assert.equal(result.amountMinor, 1);
  },
);

test(
  "keeps a zero-token request at zero",
  () => {
    const result = calculateLLMTokenCost({
      provider: "Z.AI",
      model: "GLM 5.2",
      inputTokens: 0,
      outputTokens: 0,
      policy: policy(),
    });

    assert.equal(result.amountMinor, 0);
    assert.equal(result.quantityTokens, 0);
  },
);

test(
  "rejects a provider or model mismatch",
  () => {
    assert.throws(
      () =>
        calculateLLMTokenCost({
          provider: "OTHER",
          model: "GLM 5.2",
          inputTokens: 1,
          outputTokens: 1,
          policy: policy(),
        }),
      (error: unknown) =>
        error instanceof LLMPricingPolicyError &&
        error.code === llmPricingPolicyMismatchCode,
    );
  },
);

test(
  "rejects invalid monetary policy values",
  () => {
    assert.throws(
      () =>
        assertLLMPricingPolicyV1({
          ...policy(),
          inputPriceMinorPerMillionTokens: -1,
        }),
      (error: unknown) =>
        error instanceof LLMPricingPolicyError &&
        error.code === llmPricingPolicyInvalidCode,
    );

    assert.throws(
      () =>
        assertLLMPricingPolicyV1({
          ...policy(),
          currency: "usd",
        }),
      (error: unknown) =>
        error instanceof LLMPricingPolicyError &&
        error.code === llmPricingPolicyInvalidCode,
    );

    assert.throws(
      () =>
        assertLLMPricingPolicyV1({
          ...policy(),
          effectiveFrom: "2026-07-23",
        }),
      (error: unknown) =>
        error instanceof LLMPricingPolicyError &&
        error.code === llmPricingPolicyInvalidCode,
    );
  },
);

test(
  "rejects unsafe token quantities",
  () => {
    assert.throws(
      () =>
        calculateLLMTokenCost({
          provider: "Z.AI",
          model: "GLM 5.2",
          inputTokens: Number.MAX_SAFE_INTEGER + 1,
          outputTokens: 0,
          policy: policy(),
        }),
      (error: unknown) =>
        error instanceof LLMPricingPolicyError &&
        error.code === llmPricingPolicyInvalidCode,
    );
  },
);