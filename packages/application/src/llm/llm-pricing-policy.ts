export const llmPricingPolicyInvalidCode =
  "LLM_PRICING_POLICY_INVALID";

export const llmPricingPolicyMismatchCode =
  "LLM_PRICING_POLICY_MISMATCH";

export type LLMPricingPolicyErrorCode =
  | typeof llmPricingPolicyInvalidCode
  | typeof llmPricingPolicyMismatchCode;

export interface LLMPricingPolicyV1 {
  readonly version: 1;
  readonly pricingVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly currency: string;
  readonly effectiveFrom: string;
  readonly inputPriceMinorPerMillionTokens: number;
  readonly outputPriceMinorPerMillionTokens: number;
  readonly rounding: "CEIL_TOTAL_TO_MINOR";
}

export interface LLMTokenCostInput {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly policy: LLMPricingPolicyV1;
}

export interface LLMTokenCost {
  readonly amountMinor: number;
  readonly currency: string;
  readonly quantityTokens: number;
  readonly unit: "TOKEN";
  readonly pricingVersion: string;
}

export class LLMPricingPolicyError extends Error {
  public readonly code: LLMPricingPolicyErrorCode;

  public constructor(
    code: LLMPricingPolicyErrorCode,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "LLMPricingPolicyError";
    this.code = code;
  }
}

const tokensPerMillion = 1_000_000n;

function invalid(message: string): never {
  throw new LLMPricingPolicyError(
    llmPricingPolicyInvalidCode,
    message,
  );
}

function nonBlank(
  name: string,
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return invalid(`${name} must not be blank`);
  }

  return value.trim();
}

function nonNegativeSafeInteger(
  name: string,
  value: unknown,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    return invalid(
      `${name} must be a non-negative safe integer`,
    );
  }

  return value;
}

function assertIsoInstant(
  name: string,
  value: string,
): void {
  const parsed = new Date(value);

  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString() !== value
  ) {
    invalid(`${name} must be a canonical ISO-8601 instant`);
  }
}

export function assertLLMPricingPolicyV1(
  value: unknown,
): LLMPricingPolicyV1 {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return invalid("LLM pricing policy must be an object");
  }

  const policy = value as Readonly<
    Record<string, unknown>
  >;

  if (policy["version"] !== 1) {
    return invalid(
      "LLM pricing policy version must be 1",
    );
  }

  const pricingVersion = nonBlank(
    "pricingVersion",
    policy["pricingVersion"],
  );
  const provider = nonBlank(
    "provider",
    policy["provider"],
  );
  const model = nonBlank(
    "model",
    policy["model"],
  );
  const currency = nonBlank(
    "currency",
    policy["currency"],
  );
  const effectiveFrom = nonBlank(
    "effectiveFrom",
    policy["effectiveFrom"],
  );
  const inputPriceMinorPerMillionTokens =
    nonNegativeSafeInteger(
      "inputPriceMinorPerMillionTokens",
      policy["inputPriceMinorPerMillionTokens"],
    );
  const outputPriceMinorPerMillionTokens =
    nonNegativeSafeInteger(
      "outputPriceMinorPerMillionTokens",
      policy["outputPriceMinorPerMillionTokens"],
    );

  if (!/^[A-Z]{3}$/.test(currency)) {
    return invalid(
      "currency must be an ISO 4217 uppercase code",
    );
  }

  assertIsoInstant("effectiveFrom", effectiveFrom);

  if (policy["rounding"] !== "CEIL_TOTAL_TO_MINOR") {
    return invalid(
      "rounding must be CEIL_TOTAL_TO_MINOR",
    );
  }

  return Object.freeze({
    version: 1,
    pricingVersion,
    provider,
    model,
    currency,
    effectiveFrom,
    inputPriceMinorPerMillionTokens,
    outputPriceMinorPerMillionTokens,
    rounding: "CEIL_TOTAL_TO_MINOR",
  });
}

function safeNumberFromBigInt(
  name: string,
  value: bigint,
): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return invalid(`${name} exceeds the safe integer range`);
  }

  return Number(value);
}

export function calculateLLMTokenCost(
  input: LLMTokenCostInput,
): LLMTokenCost {
  const policy = assertLLMPricingPolicyV1(
    input.policy,
  );
  const provider = nonBlank(
    "provider",
    input.provider,
  );
  const model = nonBlank("model", input.model);
  const inputTokens = nonNegativeSafeInteger(
    "inputTokens",
    input.inputTokens,
  );
  const outputTokens = nonNegativeSafeInteger(
    "outputTokens",
    input.outputTokens,
  );

  if (
    provider !== policy.provider ||
    model !== policy.model
  ) {
    throw new LLMPricingPolicyError(
      llmPricingPolicyMismatchCode,
      "LLM pricing policy does not match the provider and model.",
    );
  }

  const inputNumerator =
    BigInt(inputTokens) *
    BigInt(policy.inputPriceMinorPerMillionTokens);

  const outputNumerator =
    BigInt(outputTokens) *
    BigInt(policy.outputPriceMinorPerMillionTokens);

  const totalNumerator =
    inputNumerator + outputNumerator;

  const amountMinor =
    totalNumerator === 0n
      ? 0n
      : (
          totalNumerator +
          tokensPerMillion -
          1n
        ) / tokensPerMillion;

  const quantityTokens =
    BigInt(inputTokens) + BigInt(outputTokens);

  return Object.freeze({
    amountMinor: safeNumberFromBigInt(
      "amountMinor",
      amountMinor,
    ),
    currency: policy.currency,
    quantityTokens: safeNumberFromBigInt(
      "quantityTokens",
      quantityTokens,
    ),
    unit: "TOKEN",
    pricingVersion: policy.pricingVersion,
  });
}