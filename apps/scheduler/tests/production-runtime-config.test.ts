import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import { loadProductionRuntimeConfig } from "../src/production-runtime-config.js";

const productionRuntimeVariables = [
  "MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR",
  "OPENAI_API_KEY",
  "MEDIAPILOT_LLM_PRICING_POLICY_JSON",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_TTS_ACCESS_TOKEN",
  "GOOGLE_TTS_QUOTA_PROJECT_ID",
  "MEDIAPILOT_TTS_QUOTA_SCOPE_KEY",
  "MEDIAPILOT_TTS_QUOTA_SCOPE_AUTHORITY",
  "MEDIAPILOT_S3_ENDPOINT",
  "MEDIAPILOT_S3_REGION",
  "MEDIAPILOT_S3_BUCKET",
  "MEDIAPILOT_S3_ACCESS_KEY_ID",
  "MEDIAPILOT_S3_SECRET_ACCESS_KEY",
  "MEDIAPILOT_S3_FORCE_PATH_STYLE",
  "MEDIAPILOT_S3_KEY_PREFIX",
  "MEDIAPILOT_ASSET_TERRITORY",
  "MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON",
  "MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED",
  "MEDIAPILOT_MEDIA_TEMP_ROOT",
  "DOCKER_HOST",
] as const;

const validProductionRuntimeEnvironment: Record<string, string> = {
  MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR: "0",
  OPENAI_API_KEY: "test-openai-key",
  MEDIAPILOT_LLM_PRICING_POLICY_JSON: JSON.stringify({
    version: 1,
    pricingVersion: "test",
    provider: "zai",
    model: "test",
    currency: "USD",
    effectiveFrom: "2026-08-01T00:00:00.000Z",
    inputPriceMinorPerMillionTokens: 1,
    outputPriceMinorPerMillionTokens: 1,
    rounding: "CEIL_TOTAL_TO_MINOR",
  }),
  GOOGLE_APPLICATION_CREDENTIALS: resolve("test-google-service-account.json"),
  MEDIAPILOT_TTS_QUOTA_SCOPE_KEY: "test-scope",
  MEDIAPILOT_TTS_QUOTA_SCOPE_AUTHORITY: "DEDICATED",
  MEDIAPILOT_S3_ENDPOINT: "https://object-storage.example.test",
  MEDIAPILOT_S3_REGION: "us-east-1",
  MEDIAPILOT_S3_BUCKET: "test-bucket",
  MEDIAPILOT_S3_ACCESS_KEY_ID: "test-access-key",
  MEDIAPILOT_S3_SECRET_ACCESS_KEY: "test-secret",
  MEDIAPILOT_S3_FORCE_PATH_STYLE: "true",
  MEDIAPILOT_ASSET_TERRITORY: "FR",
  MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON: "[]",
  MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED: "true",
  MEDIAPILOT_MEDIA_TEMP_ROOT: resolve("test-media-tmp"),
  DOCKER_HOST: "unix:///var/run/docker.sock",
};

function withProductionRuntimeEnvironment<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  callback: () => T,
): T {
  const previous = new Map(
    productionRuntimeVariables.map((name) => [name, process.env[name]]),
  );

  try {
    for (const [name, value] of Object.entries(validProductionRuntimeEnvironment)) {
      process.env[name] = value;
    }
    delete process.env.GOOGLE_TTS_ACCESS_TOKEN;
    for (const [name, value] of Object.entries(overrides)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    return callback();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

test("optional production runtime authorities accept absence and Compose empty strings", () => {
  for (const variableName of [
    "GOOGLE_TTS_QUOTA_PROJECT_ID",
    "MEDIAPILOT_S3_KEY_PREFIX",
  ] as const) {
    const absent = withProductionRuntimeEnvironment(
      { [variableName]: undefined },
      loadProductionRuntimeConfig,
    );
    const empty = withProductionRuntimeEnvironment(
      { [variableName]: "" },
      loadProductionRuntimeConfig,
    );

    assert.equal(
      variableName === "GOOGLE_TTS_QUOTA_PROJECT_ID"
        ? absent.googleQuotaProjectId
        : absent.s3.keyPrefix,
      undefined,
    );
    assert.equal(
      variableName === "GOOGLE_TTS_QUOTA_PROJECT_ID"
        ? empty.googleQuotaProjectId
        : empty.s3.keyPrefix,
      undefined,
    );
  }
});

test("optional production runtime authorities reject whitespace and non-canonical values", () => {
  for (const value of [" ", "\t", " value", "value "]) {
    assert.throws(
      () =>
        withProductionRuntimeEnvironment(
          { GOOGLE_TTS_QUOTA_PROJECT_ID: value },
          loadProductionRuntimeConfig,
        ),
      /GOOGLE_TTS_QUOTA_PROJECT_ID must be bounded canonical text/u,
    );
  }

  assert.throws(
    () =>
      withProductionRuntimeEnvironment(
        { MEDIAPILOT_S3_KEY_PREFIX: "a".repeat(1_025) },
        loadProductionRuntimeConfig,
      ),
    /MEDIAPILOT_S3_KEY_PREFIX must be bounded canonical text/u,
  );
});

test("optional production runtime authorities retain canonical non-empty values", () => {
  const config = withProductionRuntimeEnvironment(
    {
      GOOGLE_TTS_QUOTA_PROJECT_ID: "test-project",
      MEDIAPILOT_S3_KEY_PREFIX: "media/",
    },
    loadProductionRuntimeConfig,
  );

  assert.equal(config.googleQuotaProjectId, "test-project");
  assert.equal(config.s3.keyPrefix, "media/");
});

test("production Google TTS requires one canonical absolute credential path and ignores legacy token", () => {
  const expected = resolve("service-account.json");
  const config = withProductionRuntimeEnvironment(
    {
      GOOGLE_APPLICATION_CREDENTIALS: expected,
      GOOGLE_TTS_ACCESS_TOKEN: "legacy-token-must-not-be-authority",
    },
    loadProductionRuntimeConfig,
  );
  assert.equal(config.googleApplicationCredentialsPath, expected);
  assert.equal("googleAccessToken" in config, false);

  assert.throws(
    () => withProductionRuntimeEnvironment(
      { GOOGLE_APPLICATION_CREDENTIALS: "relative.json" },
      loadProductionRuntimeConfig,
    ),
    /GOOGLE_APPLICATION_CREDENTIALS must be one canonical absolute path/u,
  );
  assert.throws(
    () => withProductionRuntimeEnvironment(
      { GOOGLE_APPLICATION_CREDENTIALS: undefined },
      loadProductionRuntimeConfig,
    ),
    /GOOGLE_APPLICATION_CREDENTIALS is required/u,
  );
});

test("OpenAI credentials are required when paid fallback is enabled", () => {
  assert.throws(
    () =>
      withProductionRuntimeEnvironment(
        { OPENAI_API_KEY: "", MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR:"50" },
        loadProductionRuntimeConfig,
      ),
    /OPENAI_API_KEY is required and must be bounded canonical text/u,
  );
});

test("closed editorial fallback needs no API credential and rejects malformed financial caps",()=>{
  const config=withProductionRuntimeEnvironment({OPENAI_API_KEY:undefined,MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR:undefined},loadProductionRuntimeConfig);
  assert.equal(config.openAIApiKey,"");assert.equal(config.editorialFallbackMaximumMinor,0);
  for(const value of ["-1","0.5","NaN","9007199254740992"]){
    assert.throws(()=>withProductionRuntimeEnvironment({MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR:value},loadProductionRuntimeConfig));
  }
});

test("production asset transformations have one unique sorted canonical representation", () => {
  const cropScale = withProductionRuntimeEnvironment(
    { MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON: '["CROP","SCALE"]' },
    loadProductionRuntimeConfig,
  );
  const scaleCrop = withProductionRuntimeEnvironment(
    { MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON: '["SCALE","CROP"]' },
    loadProductionRuntimeConfig,
  );

  assert.deepEqual(cropScale.assetTransformations, ["CROP", "SCALE"]);
  assert.deepEqual(scaleCrop.assetTransformations, cropScale.assetTransformations);
  assert.throws(
    () => withProductionRuntimeEnvironment(
      { MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON: '["CROP","CROP"]' },
      loadProductionRuntimeConfig,
    ),
    /duplicate/u,
  );
});
