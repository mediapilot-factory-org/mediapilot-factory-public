import { createHash } from "node:crypto";

import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";

export const ttsQuotaPolicyInvalidCode = "TTS_QUOTA_POLICY_INVALID";

export type TtsQuotaScopeAuthority = "DEDICATED" | "SHARED" | "UNKNOWN";

export interface TtsQuotaPolicyV1 {
  readonly id: string;
  readonly version: 1;
  readonly provider: "GOOGLE";
  readonly billingFamily: "NEURAL2";
  readonly sku: string;
  readonly unit: "CHARACTER";
  readonly financialPeriod: "CALENDAR_MONTH";
  readonly freeCharactersPerPeriod: string;
  readonly dedicatedScopeDefinition: string;
  readonly sharedScopeDefinition: string;
  readonly unknownScopeDefinition: string;
  readonly provenance: string;
  readonly contentHash: string;
}

type UnhashedTtsQuotaPolicyV1 = Omit<TtsQuotaPolicyV1, "contentHash">;

export class TtsQuotaPolicyError extends Error {
  public readonly code = ttsQuotaPolicyInvalidCode;
  public constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TtsQuotaPolicyError";
  }
}

function invalid(message: string): never { throw new TtsQuotaPolicyError(message); }
function nonBlank(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") return invalid(`${name} must not be blank`);
  return value.trim();
}
function positiveDecimal(name: string, value: unknown): string {
  const normalized = nonBlank(name, value);
  if (!/^[1-9][0-9]*$/u.test(normalized)) return invalid(`${name} must be a positive canonical decimal integer`);
  return normalized;
}
function policyPayload(input: UnhashedTtsQuotaPolicyV1): UnhashedTtsQuotaPolicyV1 {
  if (input.version !== 1 || input.provider !== "GOOGLE" || input.billingFamily !== "NEURAL2") return invalid("TTS quota policy must identify Google Neural2 version 1");
  if (input.unit !== "CHARACTER" || input.financialPeriod !== "CALENDAR_MONTH") return invalid("TTS quota policy must describe monthly characters");
  return Object.freeze({
    id: nonBlank("id", input.id), version: 1, provider: "GOOGLE", billingFamily: "NEURAL2",
    sku: nonBlank("sku", input.sku), unit: "CHARACTER", financialPeriod: "CALENDAR_MONTH",
    freeCharactersPerPeriod: positiveDecimal("freeCharactersPerPeriod", input.freeCharactersPerPeriod),
    dedicatedScopeDefinition: nonBlank("dedicatedScopeDefinition", input.dedicatedScopeDefinition),
    sharedScopeDefinition: nonBlank("sharedScopeDefinition", input.sharedScopeDefinition),
    unknownScopeDefinition: nonBlank("unknownScopeDefinition", input.unknownScopeDefinition),
    provenance: nonBlank("provenance", input.provenance),
  });
}
function hashPolicy(policy: UnhashedTtsQuotaPolicyV1): string {
  return createHash("sha256").update(canonicalizeJsonValue(policy), "utf8").digest("hex");
}
export function publishTtsQuotaPolicyV1(input: UnhashedTtsQuotaPolicyV1): TtsQuotaPolicyV1 {
  const policy = policyPayload(input);
  return Object.freeze({ ...policy, contentHash: hashPolicy(policy) });
}
export function assertTtsQuotaPolicyV1(value: unknown): TtsQuotaPolicyV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid("TTS quota policy must be an object");
  const candidate = value as Readonly<Record<string, unknown>>;
  const expectedKeys = ["billingFamily", "contentHash", "dedicatedScopeDefinition", "financialPeriod", "freeCharactersPerPeriod", "id", "provenance", "provider", "sharedScopeDefinition", "sku", "unit", "unknownScopeDefinition", "version"];
  const keys = Object.keys(candidate).sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return invalid("TTS quota policy contains unsupported fields");
  const policy = policyPayload({
    id: candidate["id"] as string, version: candidate["version"] as 1, provider: candidate["provider"] as "GOOGLE",
    billingFamily: candidate["billingFamily"] as "NEURAL2", sku: candidate["sku"] as string, unit: candidate["unit"] as "CHARACTER",
    financialPeriod: candidate["financialPeriod"] as "CALENDAR_MONTH", freeCharactersPerPeriod: candidate["freeCharactersPerPeriod"] as string,
    dedicatedScopeDefinition: candidate["dedicatedScopeDefinition"] as string, sharedScopeDefinition: candidate["sharedScopeDefinition"] as string,
    unknownScopeDefinition: candidate["unknownScopeDefinition"] as string, provenance: candidate["provenance"] as string,
  });
  const contentHash = nonBlank("contentHash", candidate["contentHash"]);
  if (!/^[0-9a-f]{64}$/u.test(contentHash) || contentHash !== hashPolicy(policy)) return invalid("contentHash does not match the canonical policy");
  return Object.freeze({ ...policy, contentHash });
}
export const officialGoogleNeural2TtsQuotaPolicyV1 = publishTtsQuotaPolicyV1({
  id: "google-neural2-monthly-quota-v1", version: 1, provider: "GOOGLE", billingFamily: "NEURAL2", sku: "FEBD-04B6-769B",
  unit: "CHARACTER", financialPeriod: "CALENDAR_MONTH", freeCharactersPerPeriod: "1000000",
  dedicatedScopeDefinition: "A billing scope whose monthly usage is authoritatively allocated by MediaPilot.",
  sharedScopeDefinition: "A billing scope with external usage not fully controlled by MediaPilot.",
  unknownScopeDefinition: "A billing scope whose ownership or remaining quota is not authoritative.",
  provenance: "GitHub issue #61, Google Cloud TTS quota snapshot controlled 2026-07-30",
});
