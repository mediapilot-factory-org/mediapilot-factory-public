import { createHash } from "node:crypto";
import { canonicalizeJsonValue, dossierContentHash, officialGoogleNeural2TtsPricingPolicyV1, type TTSProviderRunStartInput } from "@mediapilot/application";

export const budgetId = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export function budgetStart(n = 6): TTSProviderRunStartInput {
  const policy = officialGoogleNeural2TtsPricingPolicyV1;
  return { id: budgetId(n), workspaceId: budgetId(1), productionRunId: budgetId(2), providerType: "TTS", providerName: "GOOGLE",
    operation: "audio-master.synthesize", requestFingerprint: "a".repeat(64), startedAt: new Date("2026-11-05T00:00:00.000Z"),
    metadata: { version: 1, family: "NEURAL2", sku: policy.sku, attemptNumber: 1, maxAttempts: 3, correlationId: budgetId(3),
      generationId: budgetId(4), scriptVersionId: budgetId(5), voiceConfigVersion: "v1", voiceConfigHash: "b".repeat(64), ssmlHash: "c".repeat(64),
      countingPolicyId: "count-v1", countingPolicyVersion: "1", countingPolicyHash: "d".repeat(64), pricingPolicyId: policy.id,
      pricingPolicyVersion: "1", pricingPolicyHash: policy.contentHash, quotaPolicyId: "quota-v1", quotaPolicyVersion: "1",
      quotaPolicyHash: "e".repeat(64), inputCharacters: 625, billableCharacters: 625 } };
}
export function budgetGrant(maximumMinor = 1, currency = "USD") {
  const source = { schemaVersion: "editorial-dossier.v1", script: { hook: "Reviewed" }, contentHash: "" };
  source.contentHash = dossierContentHash(source);
  const evidence = { schemaVersion: "production-start.v1", actorId: budgetId(9), correlationId: budgetId(3), kickoffReceiptId: budgetId(7), authorizedAt: "2026-11-05T00:00:00.000Z",
    command: { commandId: budgetId(8), workspaceId: budgetId(1), channelProfileId: budgetId(10), storyId: budgetId(11), expectedStoryVersion: 1,
      expectedFactsVersion: 1, reviewSetId: budgetId(12), expectedReviewHead: "a".repeat(64), expectedSetHash: "b".repeat(64), dossierHash: source.contentHash,
      storyboardHash: "c".repeat(64), editorialDossierContentHash: "d".repeat(64), sourceDossier: source, maximumMinor, currency, reason: "Disposable budget regression" } };
  return { evidence, authorization_hash: createHash("sha256").update(canonicalizeJsonValue(evidence)).digest("hex"), authorized_by: budgetId(9),
    kickoff_receipt_id: budgetId(7), command_id: budgetId(8), authorized_at: new Date(evidence.authorizedAt),
    workspace_id: budgetId(1), channel_profile_id: budgetId(10), story_id: budgetId(11), correlation_id: budgetId(3), story_version: 1 };
}
