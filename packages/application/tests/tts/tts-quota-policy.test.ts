import assert from "node:assert/strict";
import test from "node:test";

import {
  assertTtsQuotaPolicyV1,
  officialGoogleNeural2TtsQuotaPolicyV1,
  publishTtsQuotaPolicyV1,
} from "../../src/tts/tts-quota-policy.js";

function policyInput() {
  return {
    id: "google-neural2-monthly-quota-v1", version: 1 as const, provider: "GOOGLE" as const, billingFamily: "NEURAL2" as const,
    sku: "FEBD-04B6-769B", unit: "CHARACTER" as const, financialPeriod: "CALENDAR_MONTH" as const, freeCharactersPerPeriod: "1000000",
    dedicatedScopeDefinition: "A billing scope whose monthly usage is authoritatively allocated by MediaPilot.",
    sharedScopeDefinition: "A billing scope with external usage not fully controlled by MediaPilot.",
    unknownScopeDefinition: "A billing scope whose ownership or remaining quota is not authoritative.",
    provenance: "GitHub issue #61, Google Cloud TTS quota snapshot controlled 2026-07-30",
  };
}

test("publishes the monthly financial quota without RPM data", () => {
  const policy = officialGoogleNeural2TtsQuotaPolicyV1;
  assert.equal(policy.freeCharactersPerPeriod, "1000000");
  assert.equal(policy.financialPeriod, "CALENDAR_MONTH");
  assert.equal(Object.isFrozen(policy), true);
  assert.equal("requestsPerMinute" in policy, false);
});

test("has deterministic hashes and immutable scope definitions", () => {
  const first = publishTtsQuotaPolicyV1(policyInput());
  const changed = publishTtsQuotaPolicyV1({ ...policyInput(), freeCharactersPerPeriod: "999999" });
  assert.equal(first.contentHash, officialGoogleNeural2TtsQuotaPolicyV1.contentHash);
  assert.notEqual(first.contentHash, changed.contentHash);
  assert.throws(() => { (first as { id: string }).id = "changed"; });
});

test("rejects invalid policy fields and unsupported secret fields", () => {
  assert.throws(() => publishTtsQuotaPolicyV1({ ...policyInput(), freeCharactersPerPeriod: "0" }));
  assert.throws(() => assertTtsQuotaPolicyV1({ ...officialGoogleNeural2TtsQuotaPolicyV1, ssml: "forbidden" }));
  assert.throws(() => assertTtsQuotaPolicyV1({ ...officialGoogleNeural2TtsQuotaPolicyV1, provenance: "changed" }));
});
