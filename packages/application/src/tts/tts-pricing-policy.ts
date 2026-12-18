import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";

export const ttsPricingPolicyInvalidCode = "TTS_PRICING_POLICY_INVALID";

export interface TtsPricingPolicyV1 {
  readonly id: string;
  readonly version: 1;
  readonly provider: "GOOGLE";
  readonly billingFamily: "NEURAL2";
  readonly sku: string;
  readonly currency: "USD";
  readonly unit: "CHARACTER";
  readonly referenceQuantity: string;
  readonly priceMinorPerReferenceQuantity: string;
  readonly effectiveFrom: string;
  readonly rounding: "CEIL_TOTAL_TO_MINOR";
  readonly provenance: string;
  readonly contentHash: string;
}

type UnhashedTtsPricingPolicyV1 = Omit<TtsPricingPolicyV1, "contentHash">;

export class TtsPricingPolicyError extends Error {
  public readonly code = ttsPricingPolicyInvalidCode;

  public constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TtsPricingPolicyError";
  }
}

function invalid(message: string): never {
  throw new TtsPricingPolicyError(message);
}

function nonBlank(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(`${name} must not be blank`);
  }
  return value.trim();
}

function decimalBigIntString(name: string, value: unknown, positive: boolean): string {
  const normalized = nonBlank(name, value);
  if (!/^(?:0|[1-9][0-9]*)$/u.test(normalized)) {
    return invalid(`${name} must be an unsigned canonical decimal integer`);
  }
  if (positive && normalized === "0") {
    return invalid(`${name} must be greater than zero`);
  }
  return normalized;
}

function isoInstant(name: string, value: unknown): string {
  const normalized = nonBlank(name, value);
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== normalized) {
    return invalid(`${name} must be a canonical ISO-8601 instant`);
  }
  return normalized;
}

function policyPayload(input: UnhashedTtsPricingPolicyV1): UnhashedTtsPricingPolicyV1 {
  if (input.version !== 1 || input.provider !== "GOOGLE" || input.billingFamily !== "NEURAL2") {
    return invalid("TTS pricing policy must identify Google Neural2 version 1");
  }
  if (input.currency !== "USD" || input.unit !== "CHARACTER") {
    return invalid("TTS pricing policy must use USD and CHARACTER");
  }
  if (input.rounding !== "CEIL_TOTAL_TO_MINOR") {
    return invalid("TTS pricing policy rounding must be CEIL_TOTAL_TO_MINOR");
  }

  return Object.freeze({
    id: nonBlank("id", input.id),
    version: 1,
    provider: "GOOGLE",
    billingFamily: "NEURAL2",
    sku: nonBlank("sku", input.sku),
    currency: "USD",
    unit: "CHARACTER",
    referenceQuantity: decimalBigIntString("referenceQuantity", input.referenceQuantity, true),
    priceMinorPerReferenceQuantity: decimalBigIntString(
      "priceMinorPerReferenceQuantity",
      input.priceMinorPerReferenceQuantity,
      false,
    ),
    effectiveFrom: isoInstant("effectiveFrom", input.effectiveFrom),
    rounding: "CEIL_TOTAL_TO_MINOR",
    provenance: nonBlank("provenance", input.provenance),
  });
}

function hashPolicy(policy: UnhashedTtsPricingPolicyV1): string {
  return createHash("sha256")
    .update(canonicalizeJsonValue(policy), "utf8")
    .digest("hex");
}

export function publishTtsPricingPolicyV1(input: UnhashedTtsPricingPolicyV1): TtsPricingPolicyV1 {
  const policy = policyPayload(input);
  return Object.freeze({ ...policy, contentHash: hashPolicy(policy) });
}

export function assertTtsPricingPolicyV1(value: unknown): TtsPricingPolicyV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return invalid("TTS pricing policy must be an object");
  }
  const candidate = value as Readonly<Record<string, unknown>>;
  const expectedKeys = ["billingFamily", "contentHash", "currency", "effectiveFrom", "id", "priceMinorPerReferenceQuantity", "provenance", "provider", "referenceQuantity", "rounding", "sku", "unit", "version"];
  const keys = Object.keys(candidate).sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    return invalid("TTS pricing policy contains unsupported fields");
  }
  const policy = policyPayload({
    id: candidate["id"] as string, version: candidate["version"] as 1,
    provider: candidate["provider"] as "GOOGLE", billingFamily: candidate["billingFamily"] as "NEURAL2",
    sku: candidate["sku"] as string, currency: candidate["currency"] as "USD", unit: candidate["unit"] as "CHARACTER",
    referenceQuantity: candidate["referenceQuantity"] as string, priceMinorPerReferenceQuantity: candidate["priceMinorPerReferenceQuantity"] as string,
    effectiveFrom: candidate["effectiveFrom"] as string, rounding: candidate["rounding"] as "CEIL_TOTAL_TO_MINOR", provenance: candidate["provenance"] as string,
  });
  const contentHash = nonBlank("contentHash", candidate["contentHash"]);
  if (!/^[0-9a-f]{64}$/u.test(contentHash) || contentHash !== hashPolicy(policy)) {
    return invalid("contentHash does not match the canonical policy");
  }
  return Object.freeze({ ...policy, contentHash });
}

export const officialGoogleNeural2TtsPricingPolicyV1 = publishTtsPricingPolicyV1({
  id: "google-neural2-pricing-v1", version: 1, provider: "GOOGLE", billingFamily: "NEURAL2",
  sku: "FEBD-04B6-769B", currency: "USD", unit: "CHARACTER", referenceQuantity: "1000000",
  priceMinorPerReferenceQuantity: "1600", effectiveFrom: "2026-07-30T00:00:00.000Z",
  rounding: "CEIL_TOTAL_TO_MINOR",
  provenance: "GitHub issue #61, Google Cloud TTS pricing snapshot controlled 2026-07-30",
});
