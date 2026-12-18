import { randomUUID } from "node:crypto";

import {
  audioMasterErrorCodes,
  type AudioMasterErrorCode,
} from "../audio-master/audio-master-errors.js";
import {
  assertGoogleSsmlBillingPolicyV1,
  countGoogleSsmlBillableCharacters,
} from "../tts/google-ssml-billing-policy.js";
import {
  assertTtsPricingPolicyV1,
  type TtsPricingPolicyV1,
} from "../tts/tts-pricing-policy.js";
import {
  assertTtsQuotaPolicyV1,
  type TtsQuotaPolicyV1,
  type TtsQuotaScopeAuthority,
} from "../tts/tts-quota-policy.js";
import type {
  VoiceProvider,
  VoiceSynthesisRequest,
  VoiceSynthesisResult,
} from "../voice/voice-provider.js";
import {
  VoiceProviderError,
  voiceProviderErrorClassifications,
  type VoiceProviderErrorClassification,
} from "../voice/voice-provider-error.js";
import {
  createProviderRunStartContract,
  type ProviderRunCostStatus,
  type ProviderRunTerminalStatus,
  type TTSProviderRunStartInput,
} from "./provider-run-contracts.js";
import {
  computeTTSProviderRunFingerprint,
} from "./tts-provider-run-fingerprint.js";

type GoogleSsmlBillingPolicyV1 =
  NonNullable<
    Parameters<
      typeof countGoogleSsmlBillableCharacters
    >[1]
  >;

export const ttsProviderRunInvalidCode =
  "TTS_PROVIDER_RUN_INVALID";

export const ttsProviderRunReconciliationRequiredCode =
  "TTS_PROVIDER_RUN_RECONCILIATION_REQUIRED";

const untypedVoiceProviderErrorCode =
  "TTS_PROVIDER_UNTYPED_ERROR";

export class TTSProviderRunValidationError extends Error {
  public readonly code = ttsProviderRunInvalidCode;
  public readonly classification = "VALIDATION";

  public constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TTSProviderRunValidationError";
  }
}

export class TTSProviderRunReconciliationError extends Error {
  public readonly code =
    ttsProviderRunReconciliationRequiredCode;

  public readonly cause: unknown;

  public constructor(
    message: string,
    cause: unknown,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TTSProviderRunReconciliationError";
    this.cause = cause;
  }
}

export interface TTSProviderBillingIdentity {
  readonly providerName: string;
  readonly family: string;
  readonly sku: string;
}

export interface TTSQuotaAllocationContext {
  readonly quotaScopeKey: string;
  readonly quotaPeriod: string;
  readonly scopeAuthority: TtsQuotaScopeAuthority;
}

export interface FinalizeTTSProviderRunFinancialInput {
  readonly id: string;
  readonly costLedgerEntryId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly providerType: "TTS";
  readonly status: ProviderRunTerminalStatus;
  readonly externalRequestId: string | null;
  readonly inputCharacters: number | null;
  readonly billableCharacters: number | null;
  readonly chargeableCharacters: number;
  readonly latencyMs: number;
  readonly errorClassification: string | null;
  readonly errorCode: string | null;
  readonly finishedAt: Date;
  readonly costStatus: ProviderRunCostStatus;
  readonly quotaScopeKey: string;
  readonly quotaPeriod: string;
  readonly scopeAuthority: TtsQuotaScopeAuthority;
  readonly pricingPolicy: TtsPricingPolicyV1;
  readonly quotaPolicy: TtsQuotaPolicyV1;
}

export interface TTSProviderRunFinancialEvidence {
  readonly providerRunId: string;
  readonly costLedgerEntryId: string;
  readonly productionRunId: string;
  readonly terminalStatus: ProviderRunTerminalStatus;
  readonly costStatus: ProviderRunCostStatus;
  readonly chargeableCharacters: string;
  readonly freeCharacters: string;
  readonly paidCharacters: string;
  readonly quotaRemainingBefore: string;
  readonly quotaRemainingAfter: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly pricingPolicyId: string;
  readonly pricingPolicyHash: string;
  readonly quotaPolicyId: string;
  readonly quotaPolicyHash: string;
  readonly quotaScopeKey: string;
  readonly quotaPeriod: string;
}

export interface TTSProviderRunRepository {
  start(
    input: TTSProviderRunStartInput,
    pricingPolicy?: TtsPricingPolicyV1,
  ): Promise<void>;

  finalize(
    input: FinalizeTTSProviderRunFinancialInput,
  ): Promise<TTSProviderRunFinancialEvidence>;
}

export interface ExecuteMeasuredTTSInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly generationId: string;
  readonly voiceConfigHash: string;
  readonly request: VoiceSynthesisRequest;
  readonly providerIdentity:
    TTSProviderBillingIdentity;
  readonly billingPolicy:
    GoogleSsmlBillingPolicyV1;
  readonly pricingPolicy: TtsPricingPolicyV1;
  readonly quotaPolicy: TtsQuotaPolicyV1;
  readonly quota: TTSQuotaAllocationContext;
}

export interface MeasuredTTSExecutionResult {
  readonly providerRunId: string;
  readonly costLedgerEntryId: string;
  readonly result: VoiceSynthesisResult;
  readonly financialEvidence:
    TTSProviderRunFinancialEvidence;
}

export interface TTSProviderRunRecorderOptions {
  readonly now?: () => Date;
  readonly createId?: () => string;
}

interface PreparedTTSProviderRun {
  readonly start: TTSProviderRunStartInput;
  readonly costLedgerEntryId: string;
  readonly request: VoiceSynthesisRequest;
  readonly providerIdentity:
    TTSProviderBillingIdentity;
  readonly pricingPolicy: TtsPricingPolicyV1;
  readonly quotaPolicy: TtsQuotaPolicyV1;
  readonly quota: TTSQuotaAllocationContext;
  readonly expectedBillableCharacters: number;
}

interface ExactUsage {
  readonly inputCharacters: number;
  readonly billableCharacters: number;
}

function invalid(message: string): never {
  throw new TTSProviderRunValidationError(message);
}

function nonBlank(
  value: unknown,
  name: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > 1_024
  ) {
    return invalid(
      `${name} must be a non-blank bounded string`,
    );
  }

  return value.trim();
}

function lowercaseSha256(
  value: unknown,
  name: string,
): string {
  const canonical = nonBlank(value, name);

  if (!/^[a-f0-9]{64}$/.test(canonical)) {
    return invalid(
      `${name} must be a lowercase SHA-256 hash`,
    );
  }

  return canonical;
}

function validDate(
  value: Date,
  name: string,
): Date {
  if (
    !(value instanceof Date) ||
    Number.isNaN(value.getTime())
  ) {
    return invalid(`${name} must be a valid Date`);
  }

  return new Date(value.getTime());
}

function safeNonNegativeInteger(
  value: unknown,
  name: string,
): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0
  ) {
    return invalid(
      `${name} must be a non-negative safe integer`,
    );
  }

  return value as number;
}

function canonicalDecimal(
  value: unknown,
  name: string,
): string {
  const canonical = nonBlank(value, name);

  if (!/^(?:0|[1-9][0-9]*)$/.test(canonical)) {
    return invalid(
      `${name} must be a canonical unsigned decimal integer`,
    );
  }

  return canonical;
}

function canonicalMonth(
  value: unknown,
  name: string,
): string {
  const canonical = nonBlank(value, name);

  if (!/^[0-9]{4}-(?:0[1-9]|1[0-2])$/.test(canonical)) {
    return invalid(
      `${name} must use canonical YYYY-MM format`,
    );
  }

  return canonical;
}

function ownDataProperty(
  value: unknown,
  key: string,
): unknown {
  if (
    value === null ||
    typeof value !== "object"
  ) {
    return undefined;
  }

  const descriptor =
    Object.getOwnPropertyDescriptor(
      value,
      key,
    );

  if (
    descriptor === undefined ||
    !("value" in descriptor)
  ) {
    return undefined;
  }

  return descriptor.value;
}

function quotaAuthority(
  value: unknown,
): TtsQuotaScopeAuthority {
  if (
    value !== "DEDICATED" &&
    value !== "SHARED" &&
    value !== "UNKNOWN"
  ) {
    return invalid(
      "scopeAuthority must be DEDICATED, SHARED, or UNKNOWN",
    );
  }

  return value;
}

function providerTerminalStatus(
  error: VoiceProviderError,
): ProviderRunTerminalStatus {
  return error.classification === "UNKNOWN_RESULT"
    ? "UNKNOWN"
    : "FAILED";
}

function structurallyTypedVoiceProviderError(
  error: unknown,
): VoiceProviderError | null {
  const name = ownDataProperty(error, "name");
  const classification =
    ownDataProperty(error, "classification");
  const code = ownDataProperty(error, "code");

  if (
    name !== "VoiceProviderError" ||
    !voiceProviderErrorClassifications.includes(
      classification as VoiceProviderErrorClassification,
    ) ||
    typeof code !== "string" ||
    !/^[A-Z][A-Z0-9_]{0,127}$/u.test(code)
  ) {
    return null;
  }

  return new VoiceProviderError({
    classification:
      classification as VoiceProviderErrorClassification,
    code,
    message:
      "Voice provider reported a typed failure across the runtime package boundary.",
  });
}

function structurallyTypedAudioMasterError(
  error: unknown,
): VoiceProviderError | null {
  const name = ownDataProperty(error, "name");
  const code = ownDataProperty(error, "code");

  if (
    name !== "AudioMasterError" ||
    typeof code !== "string" ||
    !audioMasterErrorCodes.includes(
      code as AudioMasterErrorCode,
    )
  ) {
    return null;
  }

  return new VoiceProviderError({
    classification: "UNKNOWN_RESULT",
    code,
    message:
      "Audio master validation reported a typed failure across the runtime package boundary.",
  });
}

function normalizeProviderError(
  error: unknown,
): VoiceProviderError {
  if (error instanceof VoiceProviderError) {
    return error;
  }

  const structurallyTyped =
    structurallyTypedVoiceProviderError(error);

  if (structurallyTyped !== null) {
    return structurallyTyped;
  }

  const structurallyTypedAudioMaster =
    structurallyTypedAudioMasterError(error);

  if (structurallyTypedAudioMaster !== null) {
    return structurallyTypedAudioMaster;
  }

  return new VoiceProviderError({
    classification: "UNKNOWN_RESULT",
    code: untypedVoiceProviderErrorCode,
    message:
      "Voice provider threw an untyped error after the physical call began.",
  });
}

function errorClassification(
  error: unknown,
): string | null {
  if (error instanceof VoiceProviderError) {
    return error.classification;
  }

  if (error instanceof TTSProviderRunValidationError) {
    return error.classification;
  }

  return null;
}

function errorCode(
  error: unknown,
): string | null {
  if (
    error instanceof VoiceProviderError ||
    error instanceof TTSProviderRunValidationError
  ) {
    return error.code;
  }

  return null;
}

function externalRequestId(
  result: unknown,
): string | null {
  const metadata =
    ownDataProperty(result, "metadata");

  const value =
    ownDataProperty(
      metadata,
      "providerRequestId",
    );

  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > 1_024
  ) {
    return null;
  }

  return value.trim();
}

function exactUsage(
  result: unknown,
  request: VoiceSynthesisRequest,
  expectedBillableCharacters: number,
): ExactUsage | null {
  const usage =
    ownDataProperty(result, "usage");

  const inputCharacters =
    ownDataProperty(
      usage,
      "inputCharacters",
    );

  const billableCharacters =
    ownDataProperty(
      usage,
      "billableCharacters",
    );

  if (
    !Number.isSafeInteger(inputCharacters) ||
    (inputCharacters as number) < 0 ||
    !Number.isSafeInteger(billableCharacters) ||
    (billableCharacters as number) < 0 ||
    (billableCharacters as number) >
      (inputCharacters as number) ||
    inputCharacters !== request.inputCharacters ||
    billableCharacters !==
      expectedBillableCharacters
  ) {
    return null;
  }

  return Object.freeze({
    inputCharacters:
      inputCharacters as number,
    billableCharacters:
      billableCharacters as number,
  });
}

function assertResultIdentity(
  result: unknown,
  prepared: PreparedTTSProviderRun,
): void {
  const metadata =
    ownDataProperty(result, "metadata");

  const providerName =
    ownDataProperty(metadata, "provider");

  if (
    providerName !==
    prepared.providerIdentity.providerName
  ) {
    invalid(
      "Voice result provider does not match the prepared TTS billing identity",
    );
  }

  if (
    exactUsage(
      result,
      prepared.request,
      prepared.expectedBillableCharacters,
    ) === null
  ) {
    invalid(
      "Voice result usage does not match the prepared TTS billing evidence",
    );
  }
}

function assertEvidence(
  evidence: TTSProviderRunFinancialEvidence,
  input: FinalizeTTSProviderRunFinancialInput,
): TTSProviderRunFinancialEvidence {
  if (
    evidence.providerRunId !== input.id ||
    evidence.costLedgerEntryId !==
      input.costLedgerEntryId ||
    evidence.productionRunId !==
      input.productionRunId
  ) {
    return invalid(
      "TTS financial evidence identity does not match the finalized ProviderRun",
    );
  }

  if (
    evidence.terminalStatus !== input.status ||
    evidence.costStatus !== input.costStatus
  ) {
    return invalid(
      "TTS financial evidence status does not match the finalization request",
    );
  }

  if (
    evidence.currency !==
      input.pricingPolicy.currency ||
    evidence.pricingPolicyId !==
      input.pricingPolicy.id ||
    evidence.pricingPolicyHash !==
      input.pricingPolicy.contentHash ||
    evidence.quotaPolicyId !==
      input.quotaPolicy.id ||
    evidence.quotaPolicyHash !==
      input.quotaPolicy.contentHash ||
    evidence.quotaScopeKey !==
      input.quotaScopeKey ||
    evidence.quotaPeriod !== input.quotaPeriod
  ) {
    return invalid(
      "TTS financial evidence does not match the active policies or quota scope",
    );
  }

  const chargeableCharacters = BigInt(
    canonicalDecimal(
      evidence.chargeableCharacters,
      "evidence.chargeableCharacters",
    ),
  );

  const freeCharacters = BigInt(
    canonicalDecimal(
      evidence.freeCharacters,
      "evidence.freeCharacters",
    ),
  );

  const paidCharacters = BigInt(
    canonicalDecimal(
      evidence.paidCharacters,
      "evidence.paidCharacters",
    ),
  );

  const quotaRemainingBefore = BigInt(
    canonicalDecimal(
      evidence.quotaRemainingBefore,
      "evidence.quotaRemainingBefore",
    ),
  );

  const quotaRemainingAfter = BigInt(
    canonicalDecimal(
      evidence.quotaRemainingAfter,
      "evidence.quotaRemainingAfter",
    ),
  );

  const amountMinor = BigInt(
    canonicalDecimal(
      evidence.amountMinor,
      "evidence.amountMinor",
    ),
  );

  const referenceQuantity = BigInt(
    input.pricingPolicy.referenceQuantity,
  );

  const priceMinorPerReferenceQuantity =
    BigInt(
      input.pricingPolicy
        .priceMinorPerReferenceQuantity,
    );

  const expectedAmountMinor =
    paidCharacters === 0n
      ? 0n
      : (
          paidCharacters *
            priceMinorPerReferenceQuantity +
          referenceQuantity -
          1n
        ) / referenceQuantity;

  if (
    chargeableCharacters !==
      BigInt(input.chargeableCharacters) ||
    freeCharacters + paidCharacters !==
      chargeableCharacters ||
    quotaRemainingAfter >
      quotaRemainingBefore ||
    quotaRemainingBefore -
      quotaRemainingAfter !== freeCharacters ||
    amountMinor !== expectedAmountMinor
  ) {
    return invalid(
      "TTS financial evidence arithmetic is inconsistent",
    );
  }

  return Object.freeze({
    ...evidence,
  });
}

export class TTSProviderRunRecorder {
  private readonly now: () => Date;
  private readonly createId: () => string;

  public constructor(
    private readonly repository:
      TTSProviderRunRepository,
    private readonly provider: VoiceProvider,
    options: TTSProviderRunRecorderOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.createId =
      options.createId ?? randomUUID;
  }

  private prepare(
    input: ExecuteMeasuredTTSInput,
  ): PreparedTTSProviderRun {
    const billingPolicy =
      assertGoogleSsmlBillingPolicyV1(
        input.billingPolicy,
      );

    const pricingPolicy =
      assertTtsPricingPolicyV1(
        input.pricingPolicy,
      );

    const quotaPolicy =
      assertTtsQuotaPolicyV1(
        input.quotaPolicy,
      );

    const providerName = nonBlank(
      input.providerIdentity.providerName,
      "providerIdentity.providerName",
    );

    const family = nonBlank(
      input.providerIdentity.family,
      "providerIdentity.family",
    );

    const sku = nonBlank(
      input.providerIdentity.sku,
      "providerIdentity.sku",
    );

    if (
      providerName !== pricingPolicy.provider ||
      providerName !== quotaPolicy.provider ||
      providerName !== billingPolicy.provider ||
      family !== pricingPolicy.billingFamily ||
      family !== quotaPolicy.billingFamily ||
      family !== billingPolicy.billingFamily ||
      sku !== pricingPolicy.sku ||
      sku !== quotaPolicy.sku
    ) {
      invalid(
        "TTS provider identity and active billing policies must describe the same provider, family, and SKU",
      );
    }

    if (
      pricingPolicy.unit !== "CHARACTER" ||
      quotaPolicy.unit !== "CHARACTER" ||
      billingPolicy.unit !== "CHARACTER"
    ) {
      invalid(
        "TTS policies must use CHARACTER units",
      );
    }

    if (input.request.input.kind !== "SSML") {
      invalid(
        "Measured Google TTS execution requires SSML input",
      );
    }

    const counts =
      countGoogleSsmlBillableCharacters(
        input.request.input.content,
        billingPolicy,
      );

    if (
      counts.inputCharacters !==
      input.request.inputCharacters
    ) {
      invalid(
        "Voice request inputCharacters does not match the billing counter",
      );
    }

    const workspaceId = nonBlank(
      input.workspaceId,
      "workspaceId",
    );

    const productionRunId = nonBlank(
      input.productionRunId,
      "productionRunId",
    );

    const generationId = nonBlank(
      input.generationId,
      "generationId",
    );

    const voiceConfigHash = lowercaseSha256(
      input.voiceConfigHash,
      "voiceConfigHash",
    );

    const quotaScopeKey = nonBlank(
      input.quota.quotaScopeKey,
      "quota.quotaScopeKey",
    );

    const quotaPeriod = canonicalMonth(
      input.quota.quotaPeriod,
      "quota.quotaPeriod",
    );

    const scopeAuthority = quotaAuthority(
      input.quota.scopeAuthority,
    );

    const metadata = Object.freeze({
      version: 1 as const,
      family,
      sku,
      attemptNumber:
        input.request.limits.attemptNumber,
      maxAttempts:
        input.request.limits.maxAttempts,
      correlationId:
        input.request.trace.correlationId,
      generationId,
      scriptVersionId:
        input.request.trace.scriptVersionId,
      voiceConfigVersion:
        input.request.trace.voiceConfigVersion,
      voiceConfigHash,
      ssmlHash: lowercaseSha256(
        input.request.trace.inputHash,
        "request.trace.inputHash",
      ),
      countingPolicyId: billingPolicy.id,
      countingPolicyVersion:
        String(billingPolicy.version),
      countingPolicyHash:
        billingPolicy.contentHash,
      pricingPolicyId: pricingPolicy.id,
      pricingPolicyVersion:
        String(pricingPolicy.version),
      pricingPolicyHash:
        pricingPolicy.contentHash,
      quotaPolicyId: quotaPolicy.id,
      quotaPolicyVersion:
        String(quotaPolicy.version),
      quotaPolicyHash:
        quotaPolicy.contentHash,
      inputCharacters: counts.inputCharacters,
      billableCharacters:
        counts.billableCharacters,
    });

    const requestFingerprint =
      computeTTSProviderRunFingerprint({
        workspaceId,
        productionRunId,
        providerName,
        operation:
          input.request.trace.operationName,
        metadata,
        limits: {
          maxInputCharacters:
            input.request.limits
              .maxInputCharacters,
          maxAudioBytes:
            input.request.limits.maxAudioBytes,
          timeoutMs:
            input.request.limits.timeoutMs,
        },
      });

    const id = nonBlank(
      this.createId(),
      "providerRunId",
    );

    const costLedgerEntryId = nonBlank(
      this.createId(),
      "costLedgerEntryId",
    );

    const startedAt = validDate(
      this.now(),
      "startedAt",
    );

    const start =
      createProviderRunStartContract({
        id,
        workspaceId,
        productionRunId,
        providerType: "TTS",
        providerName,
        operation:
          input.request.trace.operationName,
        requestFingerprint,
        startedAt,
        metadata,
      });

    if (start.providerType !== "TTS") {
      invalid(
        "Prepared ProviderRun must be TTS",
      );
    }

    return Object.freeze({
      start,
      costLedgerEntryId,
      request: input.request,
      providerIdentity: Object.freeze({
        providerName,
        family,
        sku,
      }),
      pricingPolicy,
      quotaPolicy,
      quota: Object.freeze({
        quotaScopeKey,
        quotaPeriod,
        scopeAuthority,
      }),
      expectedBillableCharacters:
        counts.billableCharacters,
    });
  }

  private async finalize(
    prepared: PreparedTTSProviderRun,
    status: ProviderRunTerminalStatus,
    error: unknown,
    result: VoiceSynthesisResult | null,
  ): Promise<TTSProviderRunFinancialEvidence> {
    const usage = exactUsage(
      result,
      prepared.request,
      prepared.expectedBillableCharacters,
    );

    const hasExactUsage = usage !== null;

    const costStatus: ProviderRunCostStatus =
      hasExactUsage &&
      prepared.quota.scopeAuthority === "DEDICATED"
        ? "CONFIRMED"
        : "ESTIMATED";

    const finishedAt = validDate(
      this.now(),
      "finishedAt",
    );

    const finalization:
      FinalizeTTSProviderRunFinancialInput = {
        id: prepared.start.id,
        costLedgerEntryId:
          prepared.costLedgerEntryId,
        workspaceId:
          prepared.start.workspaceId,
        productionRunId:
          prepared.start.productionRunId,
        providerType: "TTS",
        status,
        externalRequestId:
          externalRequestId(result),
        inputCharacters:
          usage?.inputCharacters ?? null,
        billableCharacters:
          usage?.billableCharacters ?? null,
        chargeableCharacters:
          usage?.billableCharacters ??
          prepared.expectedBillableCharacters,
        latencyMs: safeNonNegativeInteger(
          Math.max(
            0,
            finishedAt.getTime() -
              prepared.start.startedAt.getTime(),
          ),
          "latencyMs",
        ),
        errorClassification:
          errorClassification(error),
        errorCode: errorCode(error),
        finishedAt,
        costStatus,
        quotaScopeKey:
          prepared.quota.quotaScopeKey,
        quotaPeriod:
          prepared.quota.quotaPeriod,
        scopeAuthority:
          prepared.quota.scopeAuthority,
        pricingPolicy:
          prepared.pricingPolicy,
        quotaPolicy:
          prepared.quotaPolicy,
      };

    try {
      const evidence =
        await this.repository.finalize(
          finalization,
        );

      return assertEvidence(
        evidence,
        finalization,
      );
    } catch (finalizationError) {
      if (
        finalizationError instanceof
        TTSProviderRunReconciliationError
      ) {
        throw finalizationError;
      }

      throw new TTSProviderRunReconciliationError(
        "TTS ProviderRun financial finalization requires reconciliation",
        finalizationError,
      );
    }
  }

  public async execute(
    input: ExecuteMeasuredTTSInput,
  ): Promise<MeasuredTTSExecutionResult> {
    const prepared = this.prepare(input);

    await this.repository.start(
      prepared.start,
      prepared.pricingPolicy,
    );

    let result: VoiceSynthesisResult;

    try {
      result = await this.provider.synthesize(
        prepared.request,
      );
    } catch (providerError) {
      const normalizedProviderError =
        normalizeProviderError(
          providerError,
        );

      await this.finalize(
        prepared,
        providerTerminalStatus(
          normalizedProviderError,
        ),
        normalizedProviderError,
        null,
      );

      throw providerError;
    }

    try {
      assertResultIdentity(
        result,
        prepared,
      );
    } catch (validationError) {
      await this.finalize(
        prepared,
        "FAILED",
        validationError,
        result,
      );

      throw validationError;
    }

    const financialEvidence =
      await this.finalize(
        prepared,
        "SUCCEEDED",
        null,
        result,
      );

    return Object.freeze({
      providerRunId: prepared.start.id,
      costLedgerEntryId:
        prepared.costLedgerEntryId,
      result,
      financialEvidence,
    });
  }
}
