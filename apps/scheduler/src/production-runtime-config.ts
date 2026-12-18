import {
  assertLLMPricingPolicyV1,
  normalizeRightsUseContextV1,
  type LLMPricingPolicyV1,
  type TtsQuotaScopeAuthority,
} from "@mediapilot/application";
import { isAbsolute, resolve } from "node:path";

export interface ProductionRuntimeConfig {
  readonly openAIApiKey: string;
  readonly editorialFallbackMaximumMinor?: number;
  readonly llmPricingPolicy: LLMPricingPolicyV1;
  readonly googleApplicationCredentialsPath: string;
  readonly googleQuotaProjectId: string | undefined;
  readonly ttsQuotaScopeKey: string;
  readonly ttsQuotaScopeAuthority: TtsQuotaScopeAuthority;
  readonly s3: Readonly<{
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
    keyPrefix: string | undefined;
  }>;
  readonly assetTerritory: string;
  readonly assetTransformations: readonly string[];
  readonly assetAttributionApplied: boolean;
  readonly temporaryRoot: string;
  readonly piperModelDirectory?: string;
  readonly supertonicModelDirectory?: string;
  readonly dockerHost: "unix:///var/run/docker.sock";
  readonly readinessPort: number;
}

function required(name: string, maximum = 4_096): string {
  const value = process.env[name];
  if (
    value === undefined ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum
  ) {
    throw new Error(`${name} is required and must be bounded canonical text`);
  }
  return value;
}

function optional(name: string, maximum = 4_096): string | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  if (value.trim() === "" || value !== value.trim() || value.length > maximum) {
    throw new Error(`${name} must be bounded canonical text`);
  }
  return value;
}

function boolean(name: string): boolean {
  const value = required(name, 5);
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function json(name: string): unknown {
  try {
    return JSON.parse(required(name, 32_768));
  } catch {
    throw new Error(`${name} must be valid bounded JSON`);
  }
}

function stringArray(name: string): readonly string[] {
  const value = json(name);
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    value.some((item) =>
      typeof item !== "string" ||
      item.trim() === "" ||
      item !== item.trim() ||
      item.length > 128
    )
  ) {
    throw new Error(`${name} must be a bounded JSON string array`);
  }
  return Object.freeze([...value]);
}

function port(name: string, fallback: number): number {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be a TCP port`);
  }
  return value;
}

function canonicalAbsolutePath(name: string, maximum = 1_024): string {
  const value = required(name, maximum);
  if (!isAbsolute(value) || resolve(value) !== value) {
    throw new Error(`${name} must be one canonical absolute path`);
  }
  return value;
}

export function loadProductionRuntimeConfig(): ProductionRuntimeConfig {
  const scope = required("MEDIAPILOT_TTS_QUOTA_SCOPE_AUTHORITY", 9);
  if (scope !== "DEDICATED" && scope !== "SHARED" && scope !== "UNKNOWN") {
    throw new Error(
      "MEDIAPILOT_TTS_QUOTA_SCOPE_AUTHORITY must be DEDICATED, SHARED, or UNKNOWN",
    );
  }
  const temporaryRoot = canonicalAbsolutePath("MEDIAPILOT_MEDIA_TEMP_ROOT");
  const piperModelDirectory = optional("MEDIAPILOT_PIPER_MODEL_DIRECTORY", 1_024) === undefined
    ? undefined : canonicalAbsolutePath("MEDIAPILOT_PIPER_MODEL_DIRECTORY");
  const supertonicModelDirectory = optional("MEDIAPILOT_SUPERTONIC_MODEL_DIRECTORY", 1_024) === undefined
    ? undefined : canonicalAbsolutePath("MEDIAPILOT_SUPERTONIC_MODEL_DIRECTORY");
  const googleApplicationCredentialsPath = canonicalAbsolutePath(
    "GOOGLE_APPLICATION_CREDENTIALS",
  );
  const dockerHost = required("DOCKER_HOST", 256);
  if (dockerHost !== "unix:///var/run/docker.sock") {
    throw new Error("DOCKER_HOST must name the explicitly mounted production Docker socket");
  }
  const assetUseContext = normalizeRightsUseContextV1({
    platform: "YOUTUBE",
    territory: required("MEDIAPILOT_ASSET_TERRITORY", 64),
    transformations: stringArray("MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON"),
    attributionApplied: boolean("MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED"),
  });
  const editorialFallbackMaximumMinor = Number(optional("MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR", 16) ?? "0");
  if (!Number.isSafeInteger(editorialFallbackMaximumMinor) || editorialFallbackMaximumMinor < 0) {
    throw new Error("MEDIAPILOT_EDITORIAL_OPENAI_FALLBACK_MAX_MINOR must be a non-negative safe integer");
  }
  return Object.freeze({
    editorialFallbackMaximumMinor,
    openAIApiKey: editorialFallbackMaximumMinor > 0 ? required("OPENAI_API_KEY") : optional("OPENAI_API_KEY") ?? "",
    llmPricingPolicy: assertLLMPricingPolicyV1(
      json("MEDIAPILOT_LLM_PRICING_POLICY_JSON"),
    ),
    googleApplicationCredentialsPath,
    googleQuotaProjectId: optional("GOOGLE_TTS_QUOTA_PROJECT_ID"),
    ttsQuotaScopeKey: required("MEDIAPILOT_TTS_QUOTA_SCOPE_KEY", 256),
    ttsQuotaScopeAuthority: scope,
    s3: Object.freeze({
      endpoint: required("MEDIAPILOT_S3_ENDPOINT", 2_048),
      region: required("MEDIAPILOT_S3_REGION", 63),
      bucket: required("MEDIAPILOT_S3_BUCKET", 63),
      accessKeyId: required("MEDIAPILOT_S3_ACCESS_KEY_ID", 256),
      secretAccessKey: required("MEDIAPILOT_S3_SECRET_ACCESS_KEY"),
      forcePathStyle: boolean("MEDIAPILOT_S3_FORCE_PATH_STYLE"),
      keyPrefix: optional("MEDIAPILOT_S3_KEY_PREFIX", 1_024),
    }),
    assetTerritory: assetUseContext.territory,
    assetTransformations: assetUseContext.transformations,
    assetAttributionApplied: assetUseContext.attributionApplied,
    temporaryRoot,
    ...(piperModelDirectory === undefined ? {} : { piperModelDirectory }),
    ...(supertonicModelDirectory === undefined ? {} : { supertonicModelDirectory }),
    dockerHost,
    readinessPort: port("MEDIAPILOT_READINESS_PORT", 3_001),
  });
}
