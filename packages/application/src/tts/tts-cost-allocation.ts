import {
  assertTtsPricingPolicyV1,
  type TtsPricingPolicyV1,
} from "./tts-pricing-policy.js";
import {
  assertTtsQuotaPolicyV1,
  type TtsQuotaPolicyV1,
  type TtsQuotaScopeAuthority,
} from "./tts-quota-policy.js";

export const ttsCostAllocationInvalidCode =
  "TTS_COST_ALLOCATION_INVALID";

export class TtsCostAllocationError extends Error {
  public readonly code = ttsCostAllocationInvalidCode;

  public constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TtsCostAllocationError";
  }
}

export interface AllocateTtsCostInput {
  readonly billableCharacters: bigint;
  readonly quotaRemainingBefore: bigint;
  readonly scopeAuthority: TtsQuotaScopeAuthority;
  readonly pricingPolicy: TtsPricingPolicyV1;
  readonly quotaPolicy: TtsQuotaPolicyV1;
}

export interface TtsCostAllocation {
  readonly billableCharacters: bigint;
  readonly freeCharacters: bigint;
  readonly paidCharacters: bigint;
  readonly quotaRemainingBefore: bigint;
  readonly quotaRemainingAfter: bigint;
  readonly amountMinor: bigint;
  readonly costStatus: "CONFIRMED" | "ESTIMATED";
}

function nonNegative(name: string, value: bigint): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    throw new Error(`${name} must be a non-negative bigint`);
  }
  return value;
}

function ceilingDivision(numerator: bigint, denominator: bigint): bigint {
  return numerator === 0n ? 0n : (numerator + denominator - 1n) / denominator;
}

export function allocateTtsCost(input: AllocateTtsCostInput): TtsCostAllocation {
  const pricingPolicy = assertTtsPricingPolicyV1(input.pricingPolicy);
  const quotaPolicy = assertTtsQuotaPolicyV1(input.quotaPolicy);
  const billableCharacters = nonNegative("billableCharacters", input.billableCharacters);
  const quotaRemainingBefore = nonNegative("quotaRemainingBefore", input.quotaRemainingBefore);
  const freeCharactersPerPeriod = BigInt(
    quotaPolicy.freeCharactersPerPeriod,
  );

  if (quotaRemainingBefore > freeCharactersPerPeriod) {
    throw new TtsCostAllocationError(
      "quotaRemainingBefore exceeds the published free-character ceiling",
    );
  }

  if (!(["DEDICATED", "SHARED", "UNKNOWN"] as const).includes(input.scopeAuthority)) {
    throw new Error("scopeAuthority must be DEDICATED, SHARED, or UNKNOWN");
  }
  if (
    pricingPolicy.provider !== quotaPolicy.provider ||
    pricingPolicy.billingFamily !== quotaPolicy.billingFamily ||
    pricingPolicy.sku !== quotaPolicy.sku ||
    pricingPolicy.unit !== quotaPolicy.unit
  ) {
    throw new Error("TTS pricing and quota policies must describe the same billing scope");
  }

  const freeCharacters = billableCharacters < quotaRemainingBefore
    ? billableCharacters
    : quotaRemainingBefore;
  const paidCharacters = billableCharacters - freeCharacters;
  const quotaRemainingAfter = quotaRemainingBefore - freeCharacters;
  const amountMinor = ceilingDivision(
    paidCharacters * BigInt(pricingPolicy.priceMinorPerReferenceQuantity),
    BigInt(pricingPolicy.referenceQuantity),
  );

  return Object.freeze({
    billableCharacters,
    freeCharacters,
    paidCharacters,
    quotaRemainingBefore,
    quotaRemainingAfter,
    amountMinor,
    costStatus: input.scopeAuthority === "DEDICATED" ? "CONFIRMED" : "ESTIMATED",
  });
}
