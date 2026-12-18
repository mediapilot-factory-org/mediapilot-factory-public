import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import type {
  LLMProviderRunCostInput,
  LLMProviderRunFinalizeInput,
  LLMProviderRunMetadataV1,
  LLMProviderRunStartInput,
  ProviderRunCostStatus as SharedProviderRunCostStatus,
  ProviderRunTerminalStatus as SharedProviderRunTerminalStatus,
} from "../provider-run/provider-run-contracts.js";
import type {
  LLMGenerationRequest,
} from "./llm-provider.js";

export {
  providerRunCostStatuses,
  providerRunTerminalStatuses,
} from "../provider-run/provider-run-contracts.js";

export type ProviderRunCostStatus =
  SharedProviderRunCostStatus;

export type ProviderRunTerminalStatus =
  SharedProviderRunTerminalStatus;

export type ProviderRunMetadataV1 =
  LLMProviderRunMetadataV1;

export type StartProviderRunInput =
  LLMProviderRunStartInput;

export type ProviderRunCostInput =
  LLMProviderRunCostInput;

export type FinalizeProviderRunInput =
  LLMProviderRunFinalizeInput;

export interface LLMProviderIdentity {
  readonly provider: string;
  readonly model: string;
}

export interface ProviderRunRepository {
  start(input: StartProviderRunInput): Promise<void>;

  finalize(
    input: FinalizeProviderRunInput,
  ): Promise<void>;
}

export function computeLLMRequestFingerprint<TOutput>(
  request: LLMGenerationRequest<TOutput>,
  identity: LLMProviderIdentity,
): string {
  const provider =
    typeof identity.provider === "string"
      ? identity.provider.trim()
      : "";

  const model =
    typeof identity.model === "string"
      ? identity.model.trim()
      : "";

  if (provider === "" || model === "") {
    throw new Error(
      "LLM provider identity must contain a provider and model.",
    );
  }

  const payload = {
    version: 1,
    provider,
    model,
    prompt: {
      systemInstruction:
        request.prompt.systemInstruction,
      developerInstruction:
        request.prompt.developerInstruction ?? null,
      userInstruction:
        request.prompt.userInstruction,
    },
    outputSchema: {
      name: request.outputSchema.name,
      version: request.outputSchema.version,
    },
    limits: {
      maxInputTokens:
        request.limits.maxInputTokens,
      maxOutputTokens:
        request.limits.maxOutputTokens,
      timeoutMs:
        request.limits.timeoutMs,
      attemptNumber:
        request.limits.attemptNumber,
      maxAttempts:
        request.limits.maxAttempts,
    },
    trace: {
      operationName:
        request.trace.operationName,
      correlationId:
        request.trace.correlationId,
      inputHash:
        request.trace.inputHash,
      promptVersion:
        request.trace.promptVersion,
    },
  };

  return createHash("sha256")
    .update(
      canonicalizeJsonValue(payload),
      "utf8",
    )
    .digest("hex");
}