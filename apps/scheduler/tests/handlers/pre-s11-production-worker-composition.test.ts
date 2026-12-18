import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type {
  AudioQualityProcessor,
  LLMProvider,
  LLMPricingPolicyV1,
  ProductionObjectStorage,
  VoiceProvider,
} from "@mediapilot/application";

import { assertCompletePreS11StepHandlerRegistry } from "../../src/bullmq/pre-s11-production-step-handler-registry.js";
import { createPreS11ProductionWorkerHandlers } from "../../src/handlers/pre-s11-production-worker-composition.js";
import { createProductionRuntimeComposition } from "../../src/production-runtime-composition.js";
import type { ProductionRuntimeConfig } from "../../src/production-runtime-config.js";

const pool = {} as Parameters<typeof createPreS11ProductionWorkerHandlers>[0]["editorial"]["pool"];
const storage = {} as ProductionObjectStorage;
const llm: LLMProvider = { async generate() { throw new Error("not executed"); } };
const voice: VoiceProvider = { async synthesize() { throw new Error("not executed"); } };
const pricing: LLMPricingPolicyV1 = { version: 1, pricingVersion: "test", provider: "zai", model: "test", currency: "USD", effectiveFrom: "2026-08-01T00:00:00.000Z", inputPriceMinorPerMillionTokens: 1, outputPriceMinorPerMillionTokens: 1, rounding: "CEIL_TOTAL_TO_MINOR" };

function createEphemeralGoogleCredentials(): Readonly<{
  path: string;
  cleanup(): void;
}> {
  const directory = mkdtempSync(join(tmpdir(), "mpf-scheduler-google-auth-"));
  const path = join(directory, "service-account.json");
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2_048,
  });
  const privateKeyText = privateKey.export({
    format: "pem",
    type: "pkcs8",
  }).toString();

  writeFileSync(
    path,
    JSON.stringify({
      type: "service_account",
      project_id: "test-project",
      private_key_id: "ephemeral-test-key",
      private_key: privateKeyText,
      client_email:
        "mpf-tts@test-project.iam.gserviceaccount.com",
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    "utf8",
  );

  return Object.freeze({
    path,
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  });
}

test("root PRE-S11 worker composition contains exactly the ten immutable registrations", () => {
  const handlers = createPreS11ProductionWorkerHandlers({
    editorial: { pool, llmProvider: llm, pricingPolicy: pricing, limits: { targetDurationMinutes: 8, maxOutputTokens: 4096, timeoutMs: 60_000 } },
    voiceAssets: { pool, voiceProvider: voice, objectStorage: storage, audioQualityProcessor: {} as AudioQualityProcessor, quotaResolver: { async resolve() { return { quotaScopeKey: "project:test", quotaPeriod: "2026-08", scopeAuthority: "DEDICATED" }; } }, providerIdentity: { providerName: "GOOGLE", family: "NEURAL2", sku: "test" }, voiceLimits: { maxInputCharacters: 100_000, maxAudioBytes: 20_000_000, timeoutMs: 60_000, leaseDurationMs: 90_000 }, assetPolicy: { maximumCatalogVersions: 100, rightsUseContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true } } },
    render: { pool, storage },
    qcThumbnailReview: { pool, storage, qualityPolicyMaterializer: { async materializeForQualityRun() {} }, qualityPolicyAuthorities: { async findForQualityRun() { return null; } }, reviewAuthorities: { async findForHumanDecision() { return null; }, async findForStep() { return null; }, async findReviewerRole() { return null; } } },
  });

  assert.equal(handlers.length, 10);
  assertCompletePreS11StepHandlerRegistry(handlers);
  assert.deepEqual(handlers.map((handler) => handler.stepKey), [
    "editorial.ensure_story", "editorial.generate_script", "review.script",
    "media.generate_voice", "media.resolve_assets", "render.build_plan",
    "render.video", "quality.run", "media.thumbnail", "review.production",
  ]);
});

test("production runtime composition supplies the exact real ten-handler registry", () => {
  const credentials = createEphemeralGoogleCredentials();

  try {
    const config: ProductionRuntimeConfig = {
      openAIApiKey: "test-openai-secret",
      llmPricingPolicy: {
        version: 1,
        pricingVersion: "controlled-2026-08",
        provider: "OpenAI",
        model: "GPT-5.6 Luna",
        currency: "USD",
        effectiveFrom: "2026-08-01T00:00:00.000Z",
        inputPriceMinorPerMillionTokens: 1,
        outputPriceMinorPerMillionTokens: 1,
        rounding: "CEIL_TOTAL_TO_MINOR",
      },
      googleApplicationCredentialsPath: credentials.path,
      googleQuotaProjectId: "test-project",
      ttsQuotaScopeKey: "project:test-project",
      ttsQuotaScopeAuthority: "DEDICATED",
      s3: {
        endpoint: "http://127.0.0.1:9000",
        region: "us-east-1",
        bucket: "mediapilot-test",
        accessKeyId: "test-access",
        secretAccessKey: "test-secret",
        forcePathStyle: true,
        keyPrefix: "production",
      },
      assetTerritory: "EU",
      assetTransformations: [],
      assetAttributionApplied: true,
      temporaryRoot: "/private/tmp",
      dockerHost: "unix:///var/run/docker.sock",
      readinessPort: 3001,
    };
    const runtime = createProductionRuntimeComposition(pool, config);
    assert.equal(runtime.handlers.length, 10);
    assertCompletePreS11StepHandlerRegistry(runtime.handlers);
    assert.equal(runtime.providerReadinessChecks.some(check=>check.name==="openai"),false);
    assert.equal(runtime.providerReadinessChecks.some(check=>check.name==="editorial-dossier-authority"),true);
    assert.doesNotThrow(()=>createProductionRuntimeComposition(pool,{...config,openAIApiKey:"",editorialFallbackMaximumMinor:0}));
    const enabled=createProductionRuntimeComposition(pool,{...config,editorialFallbackMaximumMinor:50});
    assert.equal(enabled.providerReadinessChecks.some(check=>check.name==="openai"),true);
  }
  finally {
    credentials.cleanup();
  }
});
