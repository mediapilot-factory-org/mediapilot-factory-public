import assert from "node:assert/strict";
import test from "node:test";

import {
  EnsureStoryStepHandler,
  GenerateScriptStepHandler,
  ReviewScriptStepHandler,
  type LLMProvider,
  type LLMPricingPolicyV1,
} from "@mediapilot/application";

import {
  IncompletePreS11StepHandlerRegistryError,
  assertCompletePreS11StepHandlerRegistry,
} from "../../src/bullmq/pre-s11-production-step-handler-registry.js";
import {
  createEditorialScriptReviewProductionHandlers,
} from "../../src/handlers/editorial-script-review-handler-composition.js";

const pricingPolicy: LLMPricingPolicyV1 = Object.freeze({
  version: 1,
  pricingVersion: "zai-glm-5.2-2026-08",
  provider: "zai",
  model: "glm-5.2",
  currency: "USD",
  effectiveFrom: "2026-08-01T00:00:00.000Z",
  inputPriceMinorPerMillionTokens: 1,
  outputPriceMinorPerMillionTokens: 1,
  rounding: "CEIL_TOTAL_TO_MINOR",
});

const provider: LLMProvider = {
  async generate() {
    throw new Error("Composition test does not execute the provider.");
  },
};

function registrations() {
  return createEditorialScriptReviewProductionHandlers({
    pool: {} as Parameters<
      typeof createEditorialScriptReviewProductionHandlers
    >[0]["pool"],
    llmProvider: provider,
    pricingPolicy,
    limits: {
      targetDurationMinutes: 8,
      maxOutputTokens: 4_096,
      timeoutMs: 60_000,
    },
  });
}

test("production composition exposes only the exact three S10BIS-011 real handlers", () => {
  const result = registrations();

  assert.deepEqual(
    result.map(({ jobType, stepKey }) => ({ jobType, stepKey })),
    [
      {
        jobType: "editorial.ensure_story",
        stepKey: "editorial.ensure_story",
      },
      {
        jobType: "editorial.generate_script",
        stepKey: "editorial.generate_script",
      },
      { jobType: "review.script", stepKey: "review.script" },
    ],
  );
  assert.ok(result[0]?.handler instanceof EnsureStoryStepHandler);
  assert.ok(result[1]?.handler instanceof GenerateScriptStepHandler);
  assert.ok(result[2]?.handler instanceof ReviewScriptStepHandler);
});

test("the S10BIS-011 partial production composition cannot activate the full PRE-S11 worker", () => {
  assert.throws(
    () => assertCompletePreS11StepHandlerRegistry(registrations()),
    IncompletePreS11StepHandlerRegistryError,
  );
});

test("production composition rejects a duration outside the published Script policy", () => {
  assert.throws(
    () =>
      createEditorialScriptReviewProductionHandlers({
        pool: {} as Parameters<
          typeof createEditorialScriptReviewProductionHandlers
        >[0]["pool"],
        llmProvider: provider,
        pricingPolicy,
        limits: {
          targetDurationMinutes: 9,
          maxOutputTokens: 4_096,
          timeoutMs: 60_000,
        },
      }),
    /between 6 and 8/,
  );
});
