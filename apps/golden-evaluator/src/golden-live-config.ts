import type {
  LLMPricingPolicyV1,
} from "@mediapilot/application";

export type GoldenLiveProviderV1 =
  | "ZAI"
  | "OPENAI";

export interface GoldenLiveConfigV1 {
  readonly provider: GoldenLiveProviderV1;
  readonly databaseUrl: string;
  readonly apiKey: string;
  readonly endpoint?: string;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
  readonly pricingPolicy: LLMPricingPolicyV1;
}

type Environment = Readonly<
  Record<string, string | undefined>
>;

interface ProviderEnvironmentSpecV1 {
  readonly provider: GoldenLiveProviderV1;
  readonly providerName: string;
  readonly modelName: string;
  readonly apiKeyVariable: string;
  readonly endpointVariable: string;
  readonly pricingPrefix: string;
}

function required(
  environment: Environment,
  name: string,
): string {
  const value = environment[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} is required.`);
  }

  return value.trim();
}

function integer(
  value: string,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(value);

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }

  return parsed;
}

function selectedProvider(
  environment: Environment,
): GoldenLiveProviderV1 {
  const value = required(
    environment,
    "MEDIAPILOT_GOLDEN_PROVIDER",
  ).toUpperCase();

  if (
    value !== "ZAI" &&
    value !== "OPENAI"
  ) {
    throw new Error(
      "MEDIAPILOT_GOLDEN_PROVIDER must be ZAI or OPENAI.",
    );
  }

  return value;
}

function providerSpec(
  provider: GoldenLiveProviderV1,
): ProviderEnvironmentSpecV1 {
  switch (provider) {
    case "ZAI":
      return Object.freeze({
        provider,
        providerName: "Z.AI",
        modelName: "GLM 5.2",
        apiKeyVariable: "ZAI_API_KEY",
        endpointVariable: "ZAI_API_ENDPOINT",
        pricingPrefix: "MEDIAPILOT_ZAI",
      });

    case "OPENAI":
      return Object.freeze({
        provider,
        providerName: "OpenAI",
        modelName: "GPT-5.6 Luna",
        apiKeyVariable: "OPENAI_API_KEY",
        endpointVariable: "OPENAI_API_ENDPOINT",
        pricingPrefix: "MEDIAPILOT_OPENAI",
      });
  }
}

function pricingVariable(
  spec: ProviderEnvironmentSpecV1,
  suffix: string,
): string {
  return `${spec.pricingPrefix}_${suffix}`;
}

function optionalEndpoint(
  environment: Environment,
  name: string,
): string | undefined {
  const value = environment[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return undefined;
  }

  const canonical = value.trim();
  const url = new URL(canonical);

  if (url.protocol !== "https:") {
    throw new Error(
      `${name} must use HTTPS.`,
    );
  }

  return canonical;
}

function canonicalIsoTimestamp(
  value: string,
  name: string,
): string {
  const timestamp = new Date(value);

  if (
    !Number.isFinite(timestamp.getTime()) ||
    timestamp.toISOString() !== value
  ) {
    throw new Error(
      `${name} must be a canonical ISO timestamp.`,
    );
  }

  return value;
}

function currency(
  value: string,
  name: string,
): string {
  if (!/^[A-Z]{3}$/u.test(value)) {
    throw new Error(
      `${name} must be an uppercase ISO currency code.`,
    );
  }

  return value;
}

export function loadGoldenLiveConfig(
  environment: Environment = process.env,
): GoldenLiveConfigV1 {
  if (
    environment["MEDIAPILOT_GOLDEN_LIVE"] !== "1"
  ) {
    throw new Error(
      "Refusing live Golden evaluation: set MEDIAPILOT_GOLDEN_LIVE=1.",
    );
  }

  const provider =
    selectedProvider(environment);

  const spec =
    providerSpec(provider);

  const pricingVersionVariable =
    pricingVariable(
      spec,
      "PRICING_VERSION",
    );

  const pricingCurrencyVariable =
    pricingVariable(
      spec,
      "PRICING_CURRENCY",
    );

  const pricingEffectiveFromVariable =
    pricingVariable(
      spec,
      "PRICING_EFFECTIVE_FROM",
    );

  const inputPriceVariable =
    pricingVariable(
      spec,
      "INPUT_PRICE_MINOR_PER_MILLION_TOKENS",
    );

  const outputPriceVariable =
    pricingVariable(
      spec,
      "OUTPUT_PRICE_MINOR_PER_MILLION_TOKENS",
    );

  const pricingPolicy: LLMPricingPolicyV1 =
    Object.freeze({
      version: 1,
      pricingVersion: required(
        environment,
        pricingVersionVariable,
      ),
      provider: spec.providerName,
      model: spec.modelName,
      currency: currency(
        required(
          environment,
          pricingCurrencyVariable,
        ),
        pricingCurrencyVariable,
      ),
      effectiveFrom: canonicalIsoTimestamp(
        required(
          environment,
          pricingEffectiveFromVariable,
        ),
        pricingEffectiveFromVariable,
      ),
      inputPriceMinorPerMillionTokens:
        integer(
          required(
            environment,
            inputPriceVariable,
          ),
          inputPriceVariable,
          0,
          Number.MAX_SAFE_INTEGER,
        ),
      outputPriceMinorPerMillionTokens:
        integer(
          required(
            environment,
            outputPriceVariable,
          ),
          outputPriceVariable,
          0,
          Number.MAX_SAFE_INTEGER,
        ),
      rounding: "CEIL_TOTAL_TO_MINOR",
    });

  const endpoint = optionalEndpoint(
    environment,
    spec.endpointVariable,
  );

  return Object.freeze({
    provider,
    databaseUrl: required(
      environment,
      "DATABASE_URL",
    ),
    apiKey: required(
      environment,
      spec.apiKeyVariable,
    ),
    ...(endpoint === undefined
      ? {}
      : {
          endpoint,
        }),
    timeoutMs: integer(
      environment[
        "MEDIAPILOT_GOLDEN_LIVE_TIMEOUT_MS"
      ] ?? "60000",
      "MEDIAPILOT_GOLDEN_LIVE_TIMEOUT_MS",
      1_000,
      300_000,
    ),
    maxOutputTokens: integer(
      environment[
        "MEDIAPILOT_GOLDEN_MAX_OUTPUT_TOKENS"
      ] ?? "4096",
      "MEDIAPILOT_GOLDEN_MAX_OUTPUT_TOKENS",
      1,
      131_072,
    ),
    pricingPolicy,
  });
}
