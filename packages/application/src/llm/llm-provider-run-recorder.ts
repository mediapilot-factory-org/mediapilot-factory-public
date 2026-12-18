import { randomUUID } from "node:crypto";

import {
  LLMPricingPolicyError,
  assertLLMPricingPolicyV1,
  calculateLLMTokenCost,
  llmPricingPolicyInvalidCode,
  llmPricingPolicyMismatchCode,
  type LLMPricingPolicyV1,
} from "./llm-pricing-policy.js";
import type {
  LLMGenerationRequest,
  LLMGenerationResult,
} from "./llm-provider.js";
import {
  LLMProviderError,
} from "./llm-provider-error.js";
import {
  computeLLMRequestFingerprint,
  type LLMProviderIdentity,
  type ProviderRunRepository,
  type ProviderRunTerminalStatus,
} from "./provider-run.repository.js";

export interface LLMProviderRunRecorderOptions {
  readonly now?: () => Date;
  readonly createId?: () => string;
}

export interface StartedLLMProviderRun<TOutput> {
  readonly id: string;
  readonly costId: string;
  readonly workspaceId: string;
  readonly request: LLMGenerationRequest<TOutput>;
  readonly startedAt: Date;
}

function nonBlank(
  name: string,
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} must not be blank`);
  }

  return value.trim();
}

function validDate(
  name: string,
  value: Date,
): Date {
  if (
    !(value instanceof Date) ||
    Number.isNaN(value.getTime())
  ) {
    throw new Error(`${name} must be a valid Date`);
  }

  return new Date(value.getTime());
}

function matchesPricingPolicy<TOutput>(
  result: LLMGenerationResult<TOutput>,
  policy: LLMPricingPolicyV1,
): boolean {
  return (
    result.metadata.provider === policy.provider &&
    result.metadata.model === policy.model
  );
}

function terminalStatus(
  error: unknown,
): ProviderRunTerminalStatus {
  if (
    error instanceof LLMProviderError &&
    error.classification === "UNKNOWN_RESULT"
  ) {
    return "UNKNOWN";
  }

  return "FAILED";
}

function errorClassification(
  error: unknown,
): string | null {
  return error instanceof LLMProviderError
    ? error.classification
    : null;
}

function errorCode(
  error: unknown,
): string | null {
  if (
    error instanceof LLMProviderError ||
    error instanceof LLMPricingPolicyError
  ) {
    return error.code;
  }

  return null;
}

function pricingIdentityValue(
  name: string,
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new LLMPricingPolicyError(
      llmPricingPolicyInvalidCode,
      `${name} must not be blank`,
    );
  }

  return value.trim();
}

function assertPricingIdentity(
  identity: LLMProviderIdentity,
  policy: LLMPricingPolicyV1,
): LLMProviderIdentity {
  const provider = pricingIdentityValue(
    "provider",
    identity.provider,
  );

  const model = pricingIdentityValue(
    "model",
    identity.model,
  );

  if (
    provider !== policy.provider ||
    model !== policy.model
  ) {
    throw new LLMPricingPolicyError(
      llmPricingPolicyMismatchCode,
      "Published provider/model identity does not match the active pricing policy.",
    );
  }

  return Object.freeze({
    provider,
    model,
  });
}

export class LLMProviderRunRecorder {
  private readonly pricingPolicy:
    LLMPricingPolicyV1;

  private readonly now: () => Date;

  private readonly createId: () => string;

  public constructor(
    private readonly repository:
      ProviderRunRepository,
    pricingPolicy: LLMPricingPolicyV1,
    options: LLMProviderRunRecorderOptions = {},
  ) {
    this.pricingPolicy =
      assertLLMPricingPolicyV1(pricingPolicy);

    this.now =
      options.now ?? (() => new Date());

    this.createId =
      options.createId ?? randomUUID;
  }

  public async start<TOutput>(
    workspaceId: string,
    request: LLMGenerationRequest<TOutput>,
    providerIdentity: LLMProviderIdentity,
  ): Promise<StartedLLMProviderRun<TOutput>> {
    const canonicalWorkspaceId =
      nonBlank("workspaceId", workspaceId);

    const canonicalIdentity =
      assertPricingIdentity(
        providerIdentity,
        this.pricingPolicy,
      );

    const id = nonBlank(
      "providerRunId",
      this.createId(),
    );

    const costId = nonBlank(
      "costId",
      this.createId(),
    );

    const startedAt = validDate(
      "startedAt",
      this.now(),
    );

    await this.repository.start({
      id,
      workspaceId: canonicalWorkspaceId,
      providerType: "LLM",
      providerName:
        canonicalIdentity.provider,
      operation:
        request.trace.operationName,
      requestFingerprint:
        computeLLMRequestFingerprint(
          request,
          canonicalIdentity,
        ),
      startedAt,
      metadata: {
        version: 1,
        model: canonicalIdentity.model,
        attemptNumber:
          request.limits.attemptNumber,
        maxAttempts:
          request.limits.maxAttempts,
        correlationId:
          request.trace.correlationId,
        promptVersion:
          request.trace.promptVersion,
        inputHash:
          request.trace.inputHash,
      },
    });

    return Object.freeze({
      id,
      costId,
      workspaceId: canonicalWorkspaceId,
      request,
      startedAt,
    });
  }

  public async finalizeSuccess<TOutput>(
    started: StartedLLMProviderRun<TOutput>,
    result: LLMGenerationResult<TOutput>,
  ): Promise<void> {
    if (
      !matchesPricingPolicy(
        result,
        this.pricingPolicy,
      )
    ) {
      const mismatch =
        new LLMPricingPolicyError(
          llmPricingPolicyMismatchCode,
          "LLM result metadata does not match the active pricing policy.",
        );

      await this.finalizeFailure(
        started,
        mismatch,
        result,
      );

      throw mismatch;
    }

    const cost = calculateLLMTokenCost({
      provider: result.metadata.provider,
      model: result.metadata.model,
      inputTokens:
        result.usage.inputTokens,
      outputTokens:
        result.usage.outputTokens,
      policy: this.pricingPolicy,
    });

    const finishedAt = validDate(
      "finishedAt",
      this.now(),
    );

    await this.repository.finalize({
      id: started.id,
      workspaceId: started.workspaceId,
      providerType: "LLM",
      status: "SUCCEEDED",
      externalRequestId:
        result.metadata.providerRequestId ??
        null,
      inputUnits:
        result.usage.inputTokens,
      outputUnits:
        result.usage.outputTokens,
      latencyMs: Math.max(
        0,
        finishedAt.getTime() -
          started.startedAt.getTime(),
      ),
      errorClassification: null,
      errorCode: null,
      finishedAt,
      cost: {
        id: started.costId,
        costType: "LLM",
        amountMinor: cost.amountMinor,
        currency: cost.currency,
        quantity: cost.quantityTokens,
        unit: cost.unit,
        status: "CONFIRMED",
        pricingVersion:
          cost.pricingVersion,
      },
    });
  }

  public async finalizeFailure<TOutput>(
    started: StartedLLMProviderRun<TOutput>,
    error: unknown,
    result:
      LLMGenerationResult<TOutput> | null =
      null,
  ): Promise<void> {
    const exactUsage =
      result !== null &&
      matchesPricingPolicy(
        result,
        this.pricingPolicy,
      );

    const exactInputTokens = exactUsage
      ? result.usage.inputTokens
      : null;

    const exactOutputTokens = exactUsage
      ? result.usage.outputTokens
      : null;

    const pricedInputTokens =
      exactInputTokens ??
      started.request.limits.maxInputTokens;

    const pricedOutputTokens =
      exactOutputTokens ??
      started.request.limits.maxOutputTokens;

    const cost = calculateLLMTokenCost({
      provider: this.pricingPolicy.provider,
      model: this.pricingPolicy.model,
      inputTokens: pricedInputTokens,
      outputTokens: pricedOutputTokens,
      policy: this.pricingPolicy,
    });

    const finishedAt = validDate(
      "finishedAt",
      this.now(),
    );

    await this.repository.finalize({
      id: started.id,
      workspaceId: started.workspaceId,
      providerType: "LLM",
      status: terminalStatus(error),
      externalRequestId:
        result?.metadata.providerRequestId ??
        null,
      inputUnits: exactInputTokens,
      outputUnits: exactOutputTokens,
      latencyMs: Math.max(
        0,
        finishedAt.getTime() -
          started.startedAt.getTime(),
      ),
      errorClassification:
        errorClassification(error),
      errorCode: errorCode(error),
      finishedAt,
      cost: {
        id: started.costId,
        costType: "LLM",
        amountMinor: cost.amountMinor,
        currency: cost.currency,
        quantity: cost.quantityTokens,
        unit: cost.unit,
        status: exactUsage
          ? "CONFIRMED"
          : "ESTIMATED",
        pricingVersion:
          cost.pricingVersion,
      },
    });
  }
}