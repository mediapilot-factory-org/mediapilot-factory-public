import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateTtsCost,
  TtsCostAllocationError,
  ttsCostAllocationInvalidCode,
} from "../../src/tts/tts-cost-allocation.js";
import { officialGoogleNeural2TtsPricingPolicyV1 } from "../../src/tts/tts-pricing-policy.js";
import { officialGoogleNeural2TtsQuotaPolicyV1 } from "../../src/tts/tts-quota-policy.js";

function allocate(billableCharacters: bigint, quotaRemainingBefore: bigint, scopeAuthority: "DEDICATED" | "SHARED" | "UNKNOWN" = "DEDICATED") {
  return allocateTtsCost({ billableCharacters, quotaRemainingBefore, scopeAuthority, pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1, quotaPolicy: officialGoogleNeural2TtsQuotaPolicyV1 });
}

test("allocates zero, free, boundary, and exhausted quota deterministically", () => {
  assert.deepEqual(allocate(0n, 1_000_000n), { billableCharacters: 0n, freeCharacters: 0n, paidCharacters: 0n, quotaRemainingBefore: 1_000_000n, quotaRemainingAfter: 1_000_000n, amountMinor: 0n, costStatus: "CONFIRMED" });
  assert.equal(allocate(12n, 1_000_000n).freeCharacters, 12n);
  assert.equal(allocate(1_000_000n, 1_000_000n).amountMinor, 0n);
  assert.deepEqual(allocate(1_000_001n, 1_000_000n), { billableCharacters: 1_000_001n, freeCharacters: 1_000_000n, paidCharacters: 1n, quotaRemainingBefore: 1_000_000n, quotaRemainingAfter: 0n, amountMinor: 1n, costStatus: "CONFIRMED" });
  assert.equal(allocate(1_000_000n, 0n).amountMinor, 1600n);
});

test("uses ceiling arithmetic beyond one reference unit without numeric loss", () => {
  assert.equal(allocate(2_000_001n, 0n).amountMinor, 3201n);
  const huge = allocate(10n ** 30n, 0n);
  assert.equal(huge.paidCharacters, 10n ** 30n);
  assert.equal(huge.freeCharacters + huge.paidCharacters, huge.billableCharacters);
  assert.ok(huge.amountMinor > 0n);
});

test("marks shared and unknown scopes as estimates", () => {
  assert.equal(allocate(1n, 0n, "SHARED").costStatus, "ESTIMATED");
  assert.equal(allocate(1n, 0n, "UNKNOWN").costStatus, "ESTIMATED");
});

test("rejects negative values and incompatible policies", () => {
  assert.throws(() => allocate(-1n, 0n));
  assert.throws(() => allocate(0n, -1n));
  assert.throws(() => allocateTtsCost({ billableCharacters: 1n, quotaRemainingBefore: 0n, scopeAuthority: "DEDICATED", pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1, quotaPolicy: { ...officialGoogleNeural2TtsQuotaPolicyV1, sku: "other" } }));
});

test("rejects a quota remainder above the published free-character ceiling", () => {
  const ceiling = BigInt(
    officialGoogleNeural2TtsQuotaPolicyV1.freeCharactersPerPeriod,
  );

  for (const remainder of [ceiling + 1n, 10n ** 30n]) {
    assert.throws(
      () => allocate(1n, remainder),
      (error: unknown) =>
        error instanceof TtsCostAllocationError &&
        error.code === ttsCostAllocationInvalidCode,
    );
  }

  assert.equal(allocate(1n, ceiling).quotaRemainingBefore, ceiling);
});
