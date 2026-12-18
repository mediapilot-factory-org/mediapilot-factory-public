import { assertProductionStartBudgetForTts } from "../production-bootstrap/production-start-budget.js";
import { assertFourthVoiceRecoveryAuthority } from "./fourth-voice-recovery-authority.js";
import {
  TTSProviderRunReconciliationError,
  TTSProviderRunValidationError,
  allocateTtsCost,
  canonicalizeJsonValue,
  createProviderRunStartContract,
  type FinalizeTTSProviderRunFinancialInput,
  type TTSProviderRunFinancialEvidence,
  type TTSProviderRunMetadataV1,
  type TTSProviderRunRepository,
  type TTSProviderRunStartInput,
  type TtsPricingPolicyV1,
} from "@mediapilot/application";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const monthPattern = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/u;
const canonicalNonNegativeIntegerPattern = /^(?:0|[1-9][0-9]*)$/u;
const postgresReconciliationCodes = new Set([
  "22P02",
  "23503",
  "23505",
  "23514",
  "P0001",
  "40P01",
  "40001",
  "55P03",
]);

type TerminalStatus = FinalizeTTSProviderRunFinancialInput["status"];
type CostStatus = FinalizeTTSProviderRunFinancialInput["costStatus"];
type ScopeAuthority = FinalizeTTSProviderRunFinancialInput["scopeAuthority"];

interface ProviderRunRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly audio_master_generation_id: string;
  readonly provider_type: string;
  readonly provider_name: string;
  readonly model_name: string | null;
  readonly operation: string;
  readonly request_fingerprint: string;
  readonly status: string;
  readonly external_request_id: string | null;
  readonly input_characters: string | null;
  readonly billable_characters: string | null;
  readonly latency_ms: string | null;
  readonly cost_estimate_minor: string | null;
  readonly error_classification: string | null;
  readonly error_code: string | null;
  readonly metadata: unknown;
  readonly started_at: Date | string;
  readonly finished_at: Date | string | null;
}

interface GenerationRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly status: string;
  readonly provider_run_id: string | null;
}

interface CounterRow extends QueryResultRow {
  readonly quota_scope_key: string;
  readonly quota_period: string | Date;
  readonly provider_name: string;
  readonly billing_family: string;
  readonly sku: string;
  readonly scope_authority: string;
  readonly quota_policy_id: string;
  readonly quota_policy_version: string;
  readonly quota_policy_hash: string;
  readonly free_characters_limit: string;
  readonly free_characters_allocated: string;
}

interface EvidenceRow extends QueryResultRow {
  readonly provider_run_id: string;
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly audio_master_generation_id: string;
  readonly provider_name: string;
  readonly terminal_status: string;
  readonly external_request_id: string | null;
  readonly input_characters: string | null;
  readonly final_billable_characters: string | null;
  readonly latency_ms: string;
  readonly provider_run_cost_estimate_minor: string;
  readonly error_classification: string | null;
  readonly error_code: string | null;
  readonly finished_at: Date | string;
  readonly metadata: unknown;
  readonly cost_ledger_entry_id: string;
  readonly cost_status: string;
  readonly cost_amount_minor: string;
  readonly cost_currency: string;
  readonly cost_quantity: string;
  readonly cost_unit: string;
  readonly cost_pricing_version: string;
  readonly quota_scope_key: string;
  readonly quota_period: string | Date;
  readonly provider_name_allocated: string;
  readonly billing_family: string;
  readonly sku: string;
  readonly scope_authority: string;
  readonly counting_policy_id: string;
  readonly counting_policy_version: string;
  readonly counting_policy_hash: string;
  readonly pricing_policy_id: string;
  readonly pricing_policy_version: string;
  readonly pricing_policy_hash: string;
  readonly quota_policy_id: string;
  readonly quota_policy_version: string;
  readonly quota_policy_hash: string;
  readonly free_characters_limit: string;
  readonly chargeable_characters: string;
  readonly free_characters: string;
  readonly paid_characters: string;
  readonly quota_remaining_before: string;
  readonly quota_remaining_after: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly allocation_status: string;
  readonly occurred_at: Date | string;
  readonly winner_provider_run_id: string | null;
}

interface PreparedFinalization {
  readonly input: FinalizeTTSProviderRunFinancialInput;
  readonly exactUsage: boolean;
  readonly expectedCostStatus: CostStatus;
  readonly quotaPeriodDate: string;
}

function validation(message: string): never {
  throw new TTSProviderRunValidationError(message);
}

function reconciliation(message: string, cause?: unknown): never {
  throw new TTSProviderRunReconciliationError(message, cause);
}

function assertUuid(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    validation(`${name} must be a UUID`);
  }
}

function assertSafeNonNegative(value: unknown, name: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    validation(`${name} must be a non-negative safe integer`);
  }
}

function parsePostgresBigInt(value: unknown, field: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number" && Number.isSafeInteger(value)) {
    parsed = BigInt(value);
  } else if (
    typeof value === "string" &&
    canonicalNonNegativeIntegerPattern.test(value)
  ) {
    parsed = BigInt(value);
  } else {
    reconciliation(`Persisted ${field} is not a canonical integer`);
  }
  if (parsed < 0n) {
    reconciliation(`Persisted ${field} must be non-negative`);
  }
  return parsed;
}

function postgresBigIntEquals(
  persisted: unknown,
  expected: unknown,
  field: string,
): boolean {
  return parsePostgresBigInt(persisted, field) ===
    parsePostgresBigInt(expected, `expected ${field}`);
}

function nullablePostgresBigIntEquals(
  persisted: unknown | null,
  expected: unknown | null,
  field: string,
): boolean {
  if (persisted === null || expected === null) {
    return persisted === expected;
  }
  return postgresBigIntEquals(persisted, expected, field);
}

function assertOptionalBoundedText(value: unknown, name: string): void {
  if (
    value !== null &&
    (typeof value !== "string" || value.trim() === "" || value.length > 1_024)
  ) {
    validation(`${name} must be null or a non-blank bounded string`);
  }
}

function instant(value: Date | string): number {
  const result = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(result)) {
    reconciliation("Persisted TTS financial evidence contains an invalid instant");
  }
  return result;
}

function dateOnlyMonth(value: Date | string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      reconciliation("Persisted TTS quota period is invalid");
    }
    return `${String(value.getFullYear()).padStart(4, "0")}-${String(
      value.getMonth() + 1,
    ).padStart(2, "0")}`;
  }
  const month = value.slice(0, 7);
  if (!monthPattern.test(month)) {
    reconciliation("Persisted TTS quota period is invalid");
  }
  return month;
}

function canonicalMetadata(value: unknown): string {
  try {
    return canonicalizeJsonValue(value);
  } catch (error) {
    reconciliation("Persisted TTS ProviderRun metadata is not canonical", error);
  }
}

function metadata(value: unknown): TTSProviderRunMetadataV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    reconciliation("Persisted TTS ProviderRun metadata is invalid");
  }
  return value as TTSProviderRunMetadataV1;
}

function isTerminal(value: string): value is TerminalStatus {
  return value === "SUCCEEDED" || value === "FAILED" || value === "UNKNOWN";
}

function isPostgresErrorWithKnownCode(error: unknown): boolean {
  if (error === null || typeof error !== "object") {
    return false;
  }
  const code = Reflect.get(error, "code");
  return typeof code === "string" && postgresReconciliationCodes.has(code);
}

async function rollback(client: PoolClient | undefined): Promise<void> {
  if (client === undefined) {
    return;
  }
  try {
    await client.query("ROLLBACK");
  } catch {
    // The original failure is the reconciliation evidence that must be retained.
  }
}

function prepareFinalization(
  input: FinalizeTTSProviderRunFinancialInput,
): PreparedFinalization {
  assertUuid(input.id, "id");
  assertUuid(input.costLedgerEntryId, "costLedgerEntryId");
  assertUuid(input.workspaceId, "workspaceId");
  assertUuid(input.productionRunId, "productionRunId");
  if (input.providerType !== "TTS") {
    validation("providerType must be TTS");
  }
  if (input.status !== "SUCCEEDED" && input.status !== "FAILED" && input.status !== "UNKNOWN") {
    validation("status must be terminal");
  }
  assertOptionalBoundedText(input.externalRequestId, "externalRequestId");
  assertOptionalBoundedText(input.errorClassification, "errorClassification");
  assertOptionalBoundedText(input.errorCode, "errorCode");
  assertSafeNonNegative(input.latencyMs, "latencyMs");
  assertSafeNonNegative(input.chargeableCharacters, "chargeableCharacters");
  if (!(input.finishedAt instanceof Date) || Number.isNaN(input.finishedAt.getTime())) {
    validation("finishedAt must be a valid Date");
  }
  const exactUsage = input.inputCharacters !== null || input.billableCharacters !== null;
  if ((input.inputCharacters === null) !== (input.billableCharacters === null)) {
    validation("inputCharacters and billableCharacters must both be null or both be exact");
  }
  if (exactUsage) {
    assertSafeNonNegative(input.inputCharacters, "inputCharacters");
    assertSafeNonNegative(input.billableCharacters, "billableCharacters");
    if (input.billableCharacters > input.inputCharacters) {
      validation("billableCharacters must not exceed inputCharacters");
    }
    if (input.chargeableCharacters !== input.billableCharacters) {
      validation("chargeableCharacters must match exact billableCharacters");
    }
  }
  if (!monthPattern.test(input.quotaPeriod)) {
    validation("quotaPeriod must use canonical YYYY-MM format");
  }
  if (
    input.scopeAuthority !== "DEDICATED" &&
    input.scopeAuthority !== "SHARED" &&
    input.scopeAuthority !== "UNKNOWN"
  ) {
    validation("scopeAuthority is invalid");
  }
  if (input.status === "SUCCEEDED" && (!exactUsage || input.errorClassification !== null || input.errorCode !== null)) {
    validation("A successful TTS finalization requires exact usage and no error");
  }
  if (input.status === "UNKNOWN" && input.errorClassification !== "UNKNOWN_RESULT") {
    validation("An unknown TTS result requires UNKNOWN_RESULT classification");
  }
  const expectedCostStatus: CostStatus =
    input.status !== "UNKNOWN" &&
    input.scopeAuthority === "DEDICATED" &&
    exactUsage
      ? "CONFIRMED"
      : "ESTIMATED";
  if (input.costStatus !== expectedCostStatus) {
    validation("costStatus does not match usage precision and quota authority");
  }
  return Object.freeze({
    input,
    exactUsage,
    expectedCostStatus,
    quotaPeriodDate: `${input.quotaPeriod}-01`,
  });
}

function assertStartIdentity(row: ProviderRunRow, input: TTSProviderRunStartInput): void {
  if (
    row.workspace_id !== input.workspaceId ||
    row.production_run_id !== input.productionRunId ||
    row.audio_master_generation_id !== input.metadata.generationId ||
    row.provider_type !== "TTS" ||
    row.provider_name !== input.providerName ||
    row.model_name !== null ||
    row.operation !== input.operation ||
    row.request_fingerprint !== input.requestFingerprint ||
    row.status !== "STARTED" ||
    instant(row.started_at) !== input.startedAt.getTime() ||
    canonicalMetadata(row.metadata) !== canonicalMetadata(input.metadata)
  ) {
    validation("ProviderRun id is already associated with divergent TTS start evidence");
  }
}

function assertStartMetadataMatchesFinalization(
  row: ProviderRunRow,
  prepared: PreparedFinalization,
): TTSProviderRunMetadataV1 {
  const input = prepared.input;
  const value = metadata(row.metadata);
  assertUuid(value.generationId, "metadata.generationId");
  assertUuid(value.correlationId, "metadata.correlationId");
  assertUuid(value.scriptVersionId, "metadata.scriptVersionId");
  if (
    row.workspace_id !== input.workspaceId ||
    row.production_run_id !== input.productionRunId ||
    row.audio_master_generation_id !== value.generationId ||
    row.provider_type !== "TTS" ||
    row.provider_name !== input.pricingPolicy.provider ||
    row.provider_name !== input.quotaPolicy.provider ||
    value.family !== input.pricingPolicy.billingFamily ||
    value.family !== input.quotaPolicy.billingFamily ||
    value.sku !== input.pricingPolicy.sku ||
    value.sku !== input.quotaPolicy.sku ||
    value.pricingPolicyId !== input.pricingPolicy.id ||
    value.pricingPolicyVersion !== String(input.pricingPolicy.version) ||
    value.pricingPolicyHash !== input.pricingPolicy.contentHash ||
    value.quotaPolicyId !== input.quotaPolicy.id ||
    value.quotaPolicyVersion !== String(input.quotaPolicy.version) ||
    value.quotaPolicyHash !== input.quotaPolicy.contentHash
  ) {
    reconciliation("TTS finalization does not match immutable start identity or policies");
  }
  if (
    prepared.exactUsage &&
    (input.inputCharacters !== value.inputCharacters ||
      input.billableCharacters !== value.billableCharacters)
  ) {
    reconciliation("Exact TTS usage does not match immutable start metadata");
  }
  const expectedChargeable = prepared.exactUsage
    ? input.billableCharacters
    : value.billableCharacters;
  if (expectedChargeable === null || input.chargeableCharacters !== expectedChargeable) {
    reconciliation("Chargeable TTS usage does not match the authoritative start evidence");
  }
  if (input.finishedAt.getTime() < instant(row.started_at)) {
    reconciliation("TTS finalization predates its ProviderRun start");
  }
  return value;
}

async function lockProviderRun(client: PoolClient, id: string): Promise<ProviderRunRow> {
  const result = await client.query<ProviderRunRow>(
    `
      SELECT
        id, workspace_id, production_run_id,
        audio_master_generation_id, provider_type,
        provider_name, model_name, operation,
        request_fingerprint, status, external_request_id,
        input_characters::text, billable_characters::text,
        latency_ms::text, cost_estimate_minor::text,
        error_classification, error_code, metadata,
        started_at, finished_at
      FROM provider_runs
      WHERE id = $1
      FOR UPDATE
    `,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    reconciliation("TTS ProviderRun is absent and cannot be finalized");
  }
  return row;
}

async function lockGeneration(
  client: PoolClient,
  generationId: string,
): Promise<GenerationRow> {
  const result = await client.query<GenerationRow>(
    `
      SELECT id, workspace_id, production_run_id, status, provider_run_id
      FROM audio_master_generations
      WHERE id = $1
      FOR UPDATE
    `,
    [generationId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    reconciliation("Audio Master generation is absent");
  }
  return row;
}

function assertGenerationCanWin(
  row: GenerationRow,
  input: FinalizeTTSProviderRunFinancialInput,
  generationId: string,
  expectedPriorWinner: string | null = null,
): void {
  if (
    row.id !== generationId ||
    row.workspace_id !== input.workspaceId ||
    row.production_run_id !== input.productionRunId ||
    row.status !== "CREATING" ||
    row.provider_run_id !== expectedPriorWinner
  ) {
    reconciliation("Audio Master generation cannot accept this TTS ProviderRun winner");
  }
}

async function ensureAndLockCounter(
  client: PoolClient,
  prepared: PreparedFinalization,
  runMetadata: TTSProviderRunMetadataV1,
): Promise<CounterRow> {
  const input = prepared.input;
  await client.query(
    `
      INSERT INTO tts_quota_period_counters (
        quota_scope_key, quota_period, provider_name,
        billing_family, sku, scope_authority,
        quota_policy_id, quota_policy_version,
        quota_policy_hash, free_characters_limit,
        free_characters_allocated, created_at, updated_at
      ) VALUES (
        $1, $2::date, $3, $4, $5, $6,
        $7, $8, $9, $10::bigint, 0, $11, $11
      )
      ON CONFLICT (
        quota_scope_key, quota_period, provider_name,
        billing_family, sku
      ) DO NOTHING
    `,
    [
      input.quotaScopeKey,
      prepared.quotaPeriodDate,
      input.pricingPolicy.provider,
      runMetadata.family,
      runMetadata.sku,
      input.scopeAuthority,
      input.quotaPolicy.id,
      String(input.quotaPolicy.version),
      input.quotaPolicy.contentHash,
      input.quotaPolicy.freeCharactersPerPeriod,
      input.finishedAt,
    ],
  );
  const result = await client.query<CounterRow>(
    `
      SELECT
        quota_scope_key, quota_period, provider_name,
        billing_family, sku, scope_authority,
        quota_policy_id, quota_policy_version,
        quota_policy_hash, free_characters_limit::text,
        free_characters_allocated::text
      FROM tts_quota_period_counters
      WHERE quota_scope_key = $1
        AND quota_period = $2::date
        AND provider_name = $3
        AND billing_family = $4
        AND sku = $5
      FOR UPDATE
    `,
    [
      input.quotaScopeKey,
      prepared.quotaPeriodDate,
      input.pricingPolicy.provider,
      runMetadata.family,
      runMetadata.sku,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    reconciliation("TTS quota counter could not be locked");
  }
  const freeCharactersLimitMatches = postgresBigIntEquals(
    row.free_characters_limit,
    input.quotaPolicy.freeCharactersPerPeriod,
    "TTS quota free-character limit",
  );
  if (
    row.quota_scope_key !== input.quotaScopeKey ||
    dateOnlyMonth(row.quota_period) !== input.quotaPeriod ||
    row.provider_name !== input.pricingPolicy.provider ||
    row.billing_family !== runMetadata.family ||
    row.sku !== runMetadata.sku ||
    row.scope_authority !== input.scopeAuthority ||
    row.quota_policy_id !== input.quotaPolicy.id ||
    row.quota_policy_version !== String(input.quotaPolicy.version) ||
    row.quota_policy_hash !== input.quotaPolicy.contentHash ||
    !freeCharactersLimitMatches
  ) {
    reconciliation("Existing TTS quota counter has divergent identity, policy, or authority");
  }
  return row;
}

async function loadEvidence(client: PoolClient, providerRunId: string): Promise<EvidenceRow> {
  const result = await client.query<EvidenceRow>(
    `
      SELECT
        provider_run.id AS provider_run_id,
        provider_run.workspace_id,
        provider_run.production_run_id,
        provider_run.audio_master_generation_id,
        provider_run.provider_name,
        provider_run.status AS terminal_status,
        provider_run.external_request_id,
        provider_run.input_characters::text,
        provider_run.billable_characters::text AS final_billable_characters,
        provider_run.latency_ms::text,
        provider_run.cost_estimate_minor::text AS provider_run_cost_estimate_minor,
        provider_run.error_classification,
        provider_run.error_code,
        provider_run.finished_at,
        provider_run.metadata,
        cost.id AS cost_ledger_entry_id,
        cost.status AS cost_status,
        cost.amount_minor::text AS cost_amount_minor,
        cost.currency::text AS cost_currency,
        cost.quantity::text AS cost_quantity,
        cost.unit AS cost_unit,
        cost.pricing_version AS cost_pricing_version,
        allocation.quota_scope_key,
        allocation.quota_period,
        allocation.provider_name AS provider_name_allocated,
        allocation.billing_family,
        allocation.sku,
        allocation.scope_authority,
        allocation.counting_policy_id,
        allocation.counting_policy_version,
        allocation.counting_policy_hash,
        allocation.pricing_policy_id,
        allocation.pricing_policy_version,
        allocation.pricing_policy_hash,
        allocation.quota_policy_id,
        allocation.quota_policy_version,
        allocation.quota_policy_hash,
        allocation.free_characters_limit::text,
        allocation.billable_characters::text AS chargeable_characters,
        allocation.free_characters::text,
        allocation.paid_characters::text,
        allocation.quota_remaining_before::text,
        allocation.quota_remaining_after::text,
        allocation.amount_minor::text,
        allocation.currency::text AS currency,
        allocation.status AS allocation_status,
        allocation.occurred_at,
        generation.provider_run_id AS winner_provider_run_id
      FROM provider_runs AS provider_run
      INNER JOIN cost_ledger_entries AS cost
        ON cost.provider_run_id = provider_run.id
        AND cost.workspace_id = provider_run.workspace_id
        AND cost.production_run_id = provider_run.production_run_id
        AND cost.cost_type = 'TTS'
        AND cost.status IN ('ESTIMATED', 'CONFIRMED')
      INNER JOIN tts_quota_allocations AS allocation
        ON allocation.provider_run_id = provider_run.id
        AND allocation.cost_ledger_entry_id = cost.id
      LEFT JOIN audio_master_generations AS generation
        ON generation.id = provider_run.audio_master_generation_id
      WHERE provider_run.id = $1
    `,
    [providerRunId],
  );
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    reconciliation("Terminal TTS ProviderRun does not have exactly one persisted financial proof");
  }
  return row;
}

function assertPersistedFinalization(
  row: EvidenceRow,
  prepared: PreparedFinalization,
  runMetadata: TTSProviderRunMetadataV1,
): void {
  const input = prepared.input;
  const persistedQuotaRemainingBefore = parsePostgresBigInt(
    row.quota_remaining_before,
    "TTS allocation remaining quota before allocation",
  );
  const allocation = allocateTtsCost({
    billableCharacters: parsePostgresBigInt(
      input.chargeableCharacters,
      "expected TTS allocation billable characters",
    ),
    quotaRemainingBefore: persistedQuotaRemainingBefore,
    scopeAuthority: input.scopeAuthority,
    pricingPolicy: input.pricingPolicy,
    quotaPolicy: input.quotaPolicy,
  });
  const inputCharactersMatch = nullablePostgresBigIntEquals(
    row.input_characters,
    input.inputCharacters,
    "TTS ProviderRun input characters",
  );
  const billableCharactersMatch = nullablePostgresBigIntEquals(
    row.final_billable_characters,
    input.billableCharacters,
    "TTS ProviderRun billable characters",
  );
  const latencyMatches = postgresBigIntEquals(
    row.latency_ms,
    input.latencyMs,
    "TTS ProviderRun latency",
  );
  const amountMatches = postgresBigIntEquals(
    row.cost_amount_minor,
    allocation.amountMinor,
    "TTS cost amount",
  );
  const providerRunAmountMatches = postgresBigIntEquals(
    row.provider_run_cost_estimate_minor,
    allocation.amountMinor,
    "TTS ProviderRun cost estimate",
  );
  const costQuantityMatches = postgresBigIntEquals(
    row.cost_quantity,
    input.chargeableCharacters,
    "TTS cost quantity",
  );
  const freeCharactersLimitMatches = postgresBigIntEquals(
    row.free_characters_limit,
    input.quotaPolicy.freeCharactersPerPeriod,
    "TTS allocation free-character limit",
  );
  const chargeableCharactersMatch = postgresBigIntEquals(
    row.chargeable_characters,
    input.chargeableCharacters,
    "TTS allocation billable characters",
  );
  const freeCharactersMatch = postgresBigIntEquals(
    row.free_characters,
    allocation.freeCharacters,
    "TTS allocation free characters",
  );
  const paidCharactersMatch = postgresBigIntEquals(
    row.paid_characters,
    allocation.paidCharacters,
    "TTS allocation paid characters",
  );
  const remainingAfterMatches = postgresBigIntEquals(
    row.quota_remaining_after,
    allocation.quotaRemainingAfter,
    "TTS allocation remaining quota",
  );
  const allocationAmountMatches = postgresBigIntEquals(
    row.amount_minor,
    allocation.amountMinor,
    "TTS allocation amount",
  );
  if (
    row.provider_run_id !== input.id ||
    row.workspace_id !== input.workspaceId ||
    row.production_run_id !== input.productionRunId ||
    row.audio_master_generation_id !== runMetadata.generationId ||
    row.provider_name !== input.pricingPolicy.provider ||
    row.terminal_status !== input.status ||
    row.external_request_id !== input.externalRequestId ||
    !inputCharactersMatch ||
    !billableCharactersMatch ||
    !latencyMatches ||
    row.error_classification !== input.errorClassification ||
    row.error_code !== input.errorCode ||
    instant(row.finished_at) !== input.finishedAt.getTime() ||
    row.cost_ledger_entry_id !== input.costLedgerEntryId ||
    row.cost_status !== prepared.expectedCostStatus ||
    !providerRunAmountMatches ||
    !amountMatches ||
    row.cost_currency !== input.pricingPolicy.currency ||
    !costQuantityMatches ||
    row.cost_unit !== "CHARACTER" ||
    row.cost_pricing_version !== input.pricingPolicy.id ||
    row.quota_scope_key !== input.quotaScopeKey ||
    dateOnlyMonth(row.quota_period) !== input.quotaPeriod ||
    row.provider_name_allocated !== input.pricingPolicy.provider ||
    row.billing_family !== runMetadata.family ||
    row.sku !== runMetadata.sku ||
    row.scope_authority !== input.scopeAuthority ||
    row.counting_policy_id !== runMetadata.countingPolicyId ||
    row.counting_policy_version !== runMetadata.countingPolicyVersion ||
    row.counting_policy_hash !== runMetadata.countingPolicyHash ||
    row.pricing_policy_id !== input.pricingPolicy.id ||
    row.pricing_policy_version !== String(input.pricingPolicy.version) ||
    row.pricing_policy_hash !== input.pricingPolicy.contentHash ||
    row.quota_policy_id !== input.quotaPolicy.id ||
    row.quota_policy_version !== String(input.quotaPolicy.version) ||
    row.quota_policy_hash !== input.quotaPolicy.contentHash ||
    !freeCharactersLimitMatches ||
    !chargeableCharactersMatch ||
    !freeCharactersMatch ||
    !paidCharactersMatch ||
    !remainingAfterMatches ||
    !allocationAmountMatches ||
    row.currency !== input.pricingPolicy.currency ||
    row.allocation_status !== prepared.expectedCostStatus ||
    instant(row.occurred_at) !== input.finishedAt.getTime() ||
    (input.status === "SUCCEEDED" && row.winner_provider_run_id !== input.id)
  ) {
    reconciliation("TTS finalization diverges from persisted terminal financial proof");
  }
}

function toEvidence(row: EvidenceRow): TTSProviderRunFinancialEvidence {
  if (!isTerminal(row.terminal_status)) {
    reconciliation("Persisted TTS financial proof has a non-terminal status");
  }
  if (row.cost_status !== "CONFIRMED" && row.cost_status !== "ESTIMATED") {
    reconciliation("Persisted TTS financial proof has an invalid cost status");
  }
  return Object.freeze({
    providerRunId: row.provider_run_id,
    costLedgerEntryId: row.cost_ledger_entry_id,
    productionRunId: row.production_run_id,
    terminalStatus: row.terminal_status,
    costStatus: row.cost_status,
    chargeableCharacters: row.chargeable_characters,
    freeCharacters: row.free_characters,
    paidCharacters: row.paid_characters,
    quotaRemainingBefore: row.quota_remaining_before,
    quotaRemainingAfter: row.quota_remaining_after,
    amountMinor: row.amount_minor,
    currency: row.currency,
    pricingPolicyId: row.pricing_policy_id,
    pricingPolicyHash: row.pricing_policy_hash,
    quotaPolicyId: row.quota_policy_id,
    quotaPolicyHash: row.quota_policy_hash,
    quotaScopeKey: row.quota_scope_key,
    quotaPeriod: dateOnlyMonth(row.quota_period),
  });
}

export class PostgresTTSProviderRunRepository implements TTSProviderRunRepository {
  public constructor(private readonly pool: Pool) {}

  public async start(input: TTSProviderRunStartInput, pricingPolicy?: TtsPricingPolicyV1): Promise<void> {
    let normalized: TTSProviderRunStartInput;
    try {
      const contract = createProviderRunStartContract(input);
      if (contract.providerType !== "TTS") {
        validation("A TTS repository requires a TTS start contract");
      }
      assertUuid(contract.id, "id");
      assertUuid(contract.workspaceId, "workspaceId");
      assertUuid(contract.productionRunId, "productionRunId");
      assertUuid(contract.metadata.generationId, "metadata.generationId");
      assertUuid(contract.metadata.correlationId, "metadata.correlationId");
      assertUuid(contract.metadata.scriptVersionId, "metadata.scriptVersionId");
      normalized = contract;
    } catch (error) {
      if (error instanceof TTSProviderRunValidationError) {
        throw error;
      }
      throw new TTSProviderRunValidationError(
        "TTS ProviderRun start validation failed",
      );
    }

    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await assertProductionStartBudgetForTts(client, normalized, pricingPolicy);
      if (normalized.metadata.attemptNumber >= 4 || normalized.metadata.maxAttempts >= 4) {
        await assertFourthVoiceRecoveryAuthority(client, normalized);
      }
      await client.query(
        `
          INSERT INTO provider_runs (
            id, workspace_id, production_run_id,
            audio_master_generation_id, provider_type,
            provider_name, model_name, operation,
            request_fingerprint, status, metadata, started_at
          ) VALUES (
            $1, $2, $3, $4, 'TTS', $5, NULL, $6,
            $7, 'STARTED', $8::jsonb, $9
          )
          ON CONFLICT (id) DO NOTHING
        `,
        [
          normalized.id,
          normalized.workspaceId,
          normalized.productionRunId,
          normalized.metadata.generationId,
          normalized.providerName,
          normalized.operation,
          normalized.requestFingerprint,
          JSON.stringify(normalized.metadata),
          normalized.startedAt,
        ],
      );
      const result = await client.query<ProviderRunRow>(
        `
          SELECT
            id, workspace_id, production_run_id,
            audio_master_generation_id, provider_type,
            provider_name, model_name, operation,
            request_fingerprint, status, external_request_id,
            input_characters::text, billable_characters::text,
            latency_ms::text, cost_estimate_minor::text,
            error_classification, error_code, metadata,
            started_at, finished_at
          FROM provider_runs
          WHERE id = $1
          FOR UPDATE
        `,
        [normalized.id],
      );
      const row = result.rows[0];
      if (row === undefined) {
        validation("TTS ProviderRun start could not be persisted");
      }
      assertStartIdentity(row, normalized);
      await client.query("COMMIT");
    } catch (error) {
      await rollback(client);
      if (
        error instanceof TTSProviderRunValidationError ||
        error instanceof TTSProviderRunReconciliationError
      ) {
        throw error;
      }
      throw new TTSProviderRunReconciliationError(
        isPostgresErrorWithKnownCode(error)
          ? "PostgreSQL rejected the TTS ProviderRun start evidence"
          : "TTS ProviderRun start requires reconciliation",
        error,
      );
    } finally {
      client?.release();
    }
  }

  public async finalize(
    input: FinalizeTTSProviderRunFinancialInput,
  ): Promise<TTSProviderRunFinancialEvidence> {
    let client: PoolClient | undefined;
    try {
      const prepared = prepareFinalization(input);
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");

      const providerRun = await lockProviderRun(client, input.id);
      const runMetadata = assertStartMetadataMatchesFinalization(providerRun, prepared);

      if (isTerminal(providerRun.status)) {
        if (providerRun.status === "SUCCEEDED") {
          await lockGeneration(client, providerRun.audio_master_generation_id);
        }
        const persisted = await loadEvidence(client, input.id);
        assertPersistedFinalization(persisted, prepared, runMetadata);
        const evidence = toEvidence(persisted);
        await client.query("COMMIT");
        return evidence;
      }
      if (providerRun.status !== "STARTED") {
        reconciliation("TTS ProviderRun has an unsupported persisted state");
      }

      let expectedPriorWinner: string | null = null;
      if (input.status === "SUCCEEDED") {
        if (runMetadata.attemptNumber >= 4 || runMetadata.maxAttempts >= 4) {
          expectedPriorWinner = await assertFourthVoiceRecoveryAuthority(client, {
            id: input.id, workspaceId: input.workspaceId, productionRunId: input.productionRunId,
            providerName: providerRun.provider_name, metadata: runMetadata,
          });
        }
        const generation = await lockGeneration(client, runMetadata.generationId);
        assertGenerationCanWin(generation, input, runMetadata.generationId, expectedPriorWinner);
      }

      const counter = await ensureAndLockCounter(client, prepared, runMetadata);
      const freeCharactersLimit = parsePostgresBigInt(
        counter.free_characters_limit,
        "TTS quota free-character limit",
      );
      const freeCharactersAllocated = parsePostgresBigInt(
        counter.free_characters_allocated,
        "TTS quota allocated characters",
      );
      const quotaRemainingBefore = freeCharactersLimit - freeCharactersAllocated;
      const allocation = allocateTtsCost({
        billableCharacters: BigInt(input.chargeableCharacters),
        quotaRemainingBefore,
        scopeAuthority: input.scopeAuthority,
        pricingPolicy: input.pricingPolicy,
        quotaPolicy: input.quotaPolicy,
      });

      const terminalized = await client.query(
        `
          UPDATE provider_runs
          SET status = $2,
              external_request_id = $3,
              input_characters = $4::bigint,
              billable_characters = $5::bigint,
              latency_ms = $6::bigint,
              cost_estimate_minor = $7::bigint,
              error_classification = $8,
              error_code = $9,
              finished_at = $10
          WHERE id = $1 AND status = 'STARTED'
        `,
        [
          input.id,
          input.status,
          input.externalRequestId,
          input.inputCharacters,
          input.billableCharacters,
          input.latencyMs,
          allocation.amountMinor.toString(),
          input.errorClassification,
          input.errorCode,
          input.finishedAt,
        ],
      );
      if (terminalized.rowCount !== 1) {
        reconciliation("TTS ProviderRun lost its terminalization precondition");
      }

      await client.query(
        `
          INSERT INTO cost_ledger_entries (
            id, workspace_id, production_run_id,
            provider_run_id, cost_type, amount_minor,
            currency, status, quantity, unit,
            pricing_version, occurred_at
          ) VALUES (
            $1, $2, $3, $4, 'TTS', $5::bigint,
            $6, $7, $8::numeric, 'CHARACTER', $9, $10
          )
        `,
        [
          input.costLedgerEntryId,
          input.workspaceId,
          input.productionRunId,
          input.id,
          allocation.amountMinor.toString(),
          input.pricingPolicy.currency,
          prepared.expectedCostStatus,
          allocation.billableCharacters.toString(),
          input.pricingPolicy.id,
          input.finishedAt,
        ],
      );

      const counterUpdated = await client.query(
        `
          UPDATE tts_quota_period_counters
          SET free_characters_allocated =
                free_characters_allocated + $6::bigint,
              updated_at = GREATEST(updated_at, $7::timestamptz)
          WHERE quota_scope_key = $1
            AND quota_period = $2::date
            AND provider_name = $3
            AND billing_family = $4
            AND sku = $5
            AND free_characters_allocated = $8::bigint
        `,
        [
          input.quotaScopeKey,
          prepared.quotaPeriodDate,
          input.pricingPolicy.provider,
          runMetadata.family,
          runMetadata.sku,
          allocation.freeCharacters.toString(),
          input.finishedAt,
          freeCharactersAllocated.toString(),
        ],
      );
      if (counterUpdated.rowCount !== 1) {
        reconciliation("TTS quota counter lost its locked allocation precondition");
      }

      await client.query(
        `
          INSERT INTO tts_quota_allocations (
            provider_run_id, workspace_id, production_run_id,
            audio_master_generation_id, cost_ledger_entry_id,
            quota_scope_key, quota_period, provider_name,
            billing_family, sku, scope_authority,
            counting_policy_id, counting_policy_version,
            counting_policy_hash, pricing_policy_id,
            pricing_policy_version, pricing_policy_hash,
            quota_policy_id, quota_policy_version,
            quota_policy_hash, free_characters_limit,
            billable_characters, free_characters,
            paid_characters, quota_remaining_before,
            quota_remaining_after, amount_minor, currency,
            status, occurred_at, created_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7::date, $8,
            $9, $10, $11, $12, $13, $14, $15, $16,
            $17, $18, $19, $20, $21::bigint, $22::bigint,
            $23::bigint, $24::bigint, $25::bigint,
            $26::bigint, $27::bigint, $28, $29, $30, $30
          )
        `,
        [
          input.id,
          input.workspaceId,
          input.productionRunId,
          runMetadata.generationId,
          input.costLedgerEntryId,
          input.quotaScopeKey,
          prepared.quotaPeriodDate,
          input.pricingPolicy.provider,
          runMetadata.family,
          runMetadata.sku,
          input.scopeAuthority,
          runMetadata.countingPolicyId,
          runMetadata.countingPolicyVersion,
          runMetadata.countingPolicyHash,
          input.pricingPolicy.id,
          String(input.pricingPolicy.version),
          input.pricingPolicy.contentHash,
          input.quotaPolicy.id,
          String(input.quotaPolicy.version),
          input.quotaPolicy.contentHash,
          input.quotaPolicy.freeCharactersPerPeriod,
          allocation.billableCharacters.toString(),
          allocation.freeCharacters.toString(),
          allocation.paidCharacters.toString(),
          allocation.quotaRemainingBefore.toString(),
          allocation.quotaRemainingAfter.toString(),
          allocation.amountMinor.toString(),
          input.pricingPolicy.currency,
          prepared.expectedCostStatus,
          input.finishedAt,
        ],
      );

      if (input.status === "SUCCEEDED") {
        const linked = await client.query(
          `
            UPDATE audio_master_generations
            SET provider_run_id = $2
            WHERE id = $1
              AND workspace_id = $3
              AND production_run_id = $4
              AND status = 'CREATING'
              AND provider_run_id IS NOT DISTINCT FROM $5::uuid
          `,
          [
            runMetadata.generationId,
            input.id,
            input.workspaceId,
            input.productionRunId,
            expectedPriorWinner,
          ],
        );
        if (linked.rowCount !== 1) {
          reconciliation("Audio Master generation lost its winner-link precondition");
        }
      }

      const persisted = await loadEvidence(client, input.id);
      assertPersistedFinalization(persisted, prepared, runMetadata);
      const evidence = toEvidence(persisted);
      await client.query("COMMIT");
      return evidence;
    } catch (error) {
      await rollback(client);
      if (error instanceof TTSProviderRunReconciliationError) {
        throw error;
      }
      throw new TTSProviderRunReconciliationError(
        isPostgresErrorWithKnownCode(error)
          ? "PostgreSQL rejected atomic TTS financial reconciliation"
          : "TTS ProviderRun financial reconciliation failed",
        error,
      );
    } finally {
      client?.release();
    }
  }
}
