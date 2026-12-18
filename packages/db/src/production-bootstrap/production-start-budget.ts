import {
  assertTtsPricingPolicyV1,
  officialGoogleNeural2TtsPricingPolicyV1,
  productionStartFailure,
  type TTSProviderRunMetadataV1,
  type TTSProviderRunStartInput,
  type TtsPricingPolicyV1,
} from "@mediapilot/application";
import type { PoolClient, QueryResultRow } from "pg";
import { readProductionStartAuthorization } from "./postgres-production-start.repository.js";

type GrantRow = Parameters<typeof readProductionStartAuthorization>[0] & {
  workspace_id: string; channel_profile_id: string; story_id: string; correlation_id: string; story_version: number;
};
interface CostRow extends QueryResultRow { provider_run_id: string | null; amount_minor: string; currency: string }
interface AttemptRow extends QueryResultRow { id: string; provider_type: string; provider_name: string; metadata: TTSProviderRunMetadataV1 }
interface ClaimRow extends QueryResultRow { reserved_minor: string; currency: string }
const denied = (): never => productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
function unsigned(value: unknown): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^(0|[1-9][0-9]*)$/u.test(value)) return BigInt(value);
  return denied();
}
function grossBound(metadata: TTSProviderRunMetadataV1, provider: string, policies: readonly TtsPricingPolicyV1[], currency: string): bigint {
  const policy = policies.find(p => p.id === metadata.pricingPolicyId && String(p.version) === metadata.pricingPolicyVersion &&
    p.contentHash === metadata.pricingPolicyHash && p.provider === provider && p.billingFamily === metadata.family && p.sku === metadata.sku);
  if (!policy || policy.currency !== currency) return denied();
  // Deliberately assume no free quota: concurrent consumers may allocate the remainder first.
  const numerator = unsigned(metadata.billableCharacters) * BigInt(policy.priceMinorPerReferenceQuantity);
  const denominator = BigInt(policy.referenceQuantity);
  return (numerator + denominator - 1n) / denominator;
}
/** The caller's READ COMMITTED transaction must persist the ProviderRun before releasing this grant lock. */
export async function assertProductionStartBudgetForTts(
  client: PoolClient,
  input: TTSProviderRunStartInput,
  suppliedPolicy?: TtsPricingPolicyV1,
): Promise<void> {
  const grant = (await client.query<GrantRow>(`
    SELECT evidence.*, receipt.workspace_id, receipt.channel_profile_id, receipt.story_id,
      receipt.correlation_id, receipt.story_version
    FROM production_start_authorizations AS evidence
    JOIN story_approved_kickoff_receipts AS receipt ON receipt.id=evidence.kickoff_receipt_id
    JOIN production_runs AS production ON production.kickoff_receipt_id=receipt.id
    WHERE production.id=$1 AND production.workspace_id=$2
    FOR UPDATE OF evidence`, [input.productionRunId, input.workspaceId])).rows[0];
  // Existing historical runtimes have no grant. ADR-032 does not retroactively authorize or restart them.
  if (!grant) return;
  const command = readProductionStartAuthorization(grant).command;
  if (command.workspaceId !== input.workspaceId || command.workspaceId !== grant.workspace_id ||
      command.channelProfileId !== grant.channel_profile_id || command.storyId !== grant.story_id ||
      command.expectedStoryVersion !== grant.story_version || input.metadata.correlationId !== grant.correlation_id) {
    return productionStartFailure("PRODUCTION_START_CONFLICT");
  }
  if (command.voiceQualification) return denied();
  const policies = [officialGoogleNeural2TtsPricingPolicyV1];
  if (suppliedPolicy) policies.push(assertTtsPricingPolicyV1(suppliedPolicy));
  // V1 pricing is exclusively USD. Never interpret a EUR pilot ceiling as a USD ceiling.
  const incomingBound = grossBound(input.metadata, input.providerName, policies, command.currency);
  const costs = (await client.query<CostRow>(`
    SELECT provider_run_id, amount_minor::text, currency FROM cost_ledger_entries
    WHERE workspace_id=$1 AND production_run_id=$2`, [input.workspaceId, input.productionRunId])).rows;
  const paidByAttempt = new Map<string, bigint>();
  let committed = 0n;
  for (const cost of costs) {
    if (cost.currency !== command.currency || !/^-?(0|[1-9][0-9]*)$/u.test(cost.amount_minor)) return denied();
    // Refunds/adjustments cannot authorize another externally uncertain attempt.
    const amount = BigInt(cost.amount_minor) > 0n ? BigInt(cost.amount_minor) : 0n;
    committed += amount;
    if (cost.provider_run_id) paidByAttempt.set(cost.provider_run_id, (paidByAttempt.get(cost.provider_run_id) ?? 0n) + amount);
  }
  const attempts = (await client.query<AttemptRow>(`
    SELECT id, provider_type, provider_name, metadata FROM provider_runs
    WHERE workspace_id=$1 AND production_run_id=$2 AND provider_type='TTS'`, [input.workspaceId, input.productionRunId])).rows;
  let replay = false;
  for (const attempt of attempts) {
    const gross = grossBound(attempt.metadata, attempt.provider_name, policies, command.currency);
    const settled = paidByAttempt.get(attempt.id) ?? 0n;
    if (gross > settled) committed += gross - settled;
    if (attempt.id === input.id) replay = true;
  }
  // A paid editorial claim may predate runtime creation and therefore lack production_run_id.
  // Keep its full reservation even when its result is blocked or externally uncertain.
  const claims = (await client.query<ClaimRow>(`
    SELECT reserved_minor::text, currency FROM editorial_generation_claims
    WHERE workspace_id=$1 AND story_id=$2 AND route='OPENAI_API'
      AND target->>'correlationId'=$3 AND target->>'storyVersion'=$4`,
    [input.workspaceId, grant.story_id, grant.correlation_id, String(grant.story_version)])).rows;
  for (const claim of claims) {
    if (claim.currency !== command.currency) return denied();
    committed += unsigned(claim.reserved_minor);
  }
  if (committed + (replay ? 0n : incomingBound) > BigInt(command.maximumMinor)) return denied();
}
