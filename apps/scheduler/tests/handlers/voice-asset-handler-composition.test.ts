import assert from "node:assert/strict";
import test from "node:test";

import {
  ProductionGenerateVoiceStepHandler,
  ProductionResolveAssetsStepHandler,
  type AudioQualityProcessor,
  type LLMProvider,
  type LLMPricingPolicyV1,
  type ProductionObjectStorage,
  type VoiceProvider,
} from "@mediapilot/application";

import {
  IncompletePreS11StepHandlerRegistryError,
  assertCompletePreS11StepHandlerRegistry,
} from "../../src/bullmq/pre-s11-production-step-handler-registry.js";
import {
  createEditorialScriptReviewProductionHandlers,
} from "../../src/handlers/editorial-script-review-handler-composition.js";
import {
  createVoiceAssetProductionHandlers,
} from "../../src/handlers/voice-asset-handler-composition.js";

const pool = {} as Parameters<
  typeof createVoiceAssetProductionHandlers
>[0]["pool"];

const llmPricing: LLMPricingPolicyV1 = Object.freeze({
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

const llmProvider: LLMProvider = {
  async generate() {
    throw new Error("composition-only provider");
  },
};

const voiceProvider: VoiceProvider = {
  async synthesize() {
    throw new Error("composition-only provider");
  },
};

function registrations() {
  return createVoiceAssetProductionHandlers({
    pool,
    voiceProvider,
    objectStorage: {} as ProductionObjectStorage,
    audioQualityProcessor: {} as AudioQualityProcessor,
    quotaResolver: {
      resolve: async () => ({
        quotaScopeKey: "project:test",
        quotaPeriod: "2026-08",
        scopeAuthority: "DEDICATED",
      }),
    },
    providerIdentity: {
      providerName: "GOOGLE",
      family: "NEURAL2",
      sku: "FEBD-04B6-769B",
    },
    voiceLimits: {
      maxInputCharacters: 100_000,
      maxAudioBytes: 20_000_000,
      timeoutMs: 60_000,
      leaseDurationMs: 90_000,
    },
    assetPolicy: {
      maximumCatalogVersions: 100,
      rightsUseContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
    },
  });
}

test("production composition registers only the two real S10BIS-012 handlers", () => {
  const result = registrations();
  assert.deepEqual(
    result.map(({ jobType, stepKey }) => ({ jobType, stepKey })),
    [
      { jobType: "media.generate_voice", stepKey: "media.generate_voice" },
      { jobType: "media.resolve_assets", stepKey: "media.resolve_assets" },
    ],
  );
  assert.ok(result[0]?.handler instanceof ProductionGenerateVoiceStepHandler);
  assert.ok(result[1]?.handler instanceof ProductionResolveAssetsStepHandler);
});

test("the exact registry still rejects the five real 011/012 handlers and reports five missing", () => {
  const five = [
    ...createEditorialScriptReviewProductionHandlers({
      pool,
      llmProvider,
      pricingPolicy: llmPricing,
      limits: {
        targetDurationMinutes: 8,
        maxOutputTokens: 4_096,
        timeoutMs: 60_000,
      },
    }),
    ...registrations(),
  ];
  assert.equal(five.length, 5);
  assert.throws(
    () => assertCompletePreS11StepHandlerRegistry(five),
    (error: unknown) =>
      error instanceof IncompletePreS11StepHandlerRegistryError &&
      error.message.includes("render.build_plan") &&
      error.message.includes("review.production"),
  );
});
