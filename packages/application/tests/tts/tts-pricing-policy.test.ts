import assert from "node:assert/strict";
import test from "node:test";

import {
  assertTtsPricingPolicyV1,
  officialGoogleNeural2TtsPricingPolicyV1,
  publishTtsPricingPolicyV1,
} from "../../src/tts/tts-pricing-policy.js";

function policyInput() {
  return {
    id: "google-neural2-pricing-v1", version: 1 as const, provider: "GOOGLE" as const, billingFamily: "NEURAL2" as const,
    sku: "FEBD-04B6-769B", currency: "USD" as const, unit: "CHARACTER" as const, referenceQuantity: "1000000",
    priceMinorPerReferenceQuantity: "1600", effectiveFrom: "2026-07-30T00:00:00.000Z", rounding: "CEIL_TOTAL_TO_MINOR" as const,
    provenance: "GitHub issue #61, Google Cloud TTS pricing snapshot controlled 2026-07-30",
  };
}

test("publishes the authorized Neural2 pricing snapshot immutably", () => {
  const policy = officialGoogleNeural2TtsPricingPolicyV1;
  assert.equal(policy.priceMinorPerReferenceQuantity, "1600");
  assert.equal(policy.referenceQuantity, "1000000");
  assert.equal(Object.isFrozen(policy), true);
  assert.throws(() => { (policy as { sku: string }).sku = "changed"; });
});

test("keeps hashes stable and changes them for normative fields", () => {
  const first = publishTtsPricingPolicyV1(policyInput());
  const second = publishTtsPricingPolicyV1(policyInput());
  const changed = publishTtsPricingPolicyV1({ ...policyInput(), sku: "DIFFERENT" });
  assert.equal(first.contentHash, second.contentHash);
  assert.notEqual(first.contentHash, changed.contentHash);
});

test("rejects invalid, tampered, and unsupported policy data", () => {
  assert.throws(() => publishTtsPricingPolicyV1({ ...policyInput(), referenceQuantity: "01" }));
  assert.throws(() => publishTtsPricingPolicyV1({ ...policyInput(), effectiveFrom: "2026-07-30" }));
  assert.throws(() => assertTtsPricingPolicyV1({ ...officialGoogleNeural2TtsPricingPolicyV1, secret: "no" }));
  assert.throws(() => assertTtsPricingPolicyV1({ ...officialGoogleNeural2TtsPricingPolicyV1, sku: "changed" }));
});
