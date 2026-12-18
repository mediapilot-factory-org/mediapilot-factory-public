import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import {
  createProviderRunStartContract,
  type TTSProviderRunMetadataV1,
} from "./provider-run-contracts.js";

export interface TTSProviderRunFingerprintLimits {
  readonly maxInputCharacters: number;
  readonly maxAudioBytes: number;
  readonly timeoutMs: number;
}

export interface ComputeTTSProviderRunFingerprintInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly providerName: string;
  readonly operation: string;
  readonly metadata: TTSProviderRunMetadataV1;
  readonly limits: TTSProviderRunFingerprintLimits;
}

function positiveSafeInteger(
  value: unknown,
  name: string,
): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1
  ) {
    throw new Error(
      `${name} must be a positive safe integer`,
    );
  }

  return value as number;
}

export function computeTTSProviderRunFingerprint(
  input: ComputeTTSProviderRunFingerprintInput,
): string {
  const normalized =
    createProviderRunStartContract({
      id: "tts-fingerprint-validation",
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      providerType: "TTS",
      providerName: input.providerName,
      operation: input.operation,
      requestFingerprint: "0".repeat(64),
      startedAt: new Date(0),
      metadata: input.metadata,
    });

  if (normalized.providerType !== "TTS") {
    throw new Error(
      "TTS fingerprint input must produce a TTS ProviderRun contract",
    );
  }

  const maxInputCharacters =
    positiveSafeInteger(
      input.limits.maxInputCharacters,
      "limits.maxInputCharacters",
    );

  const maxAudioBytes =
    positiveSafeInteger(
      input.limits.maxAudioBytes,
      "limits.maxAudioBytes",
    );

  const timeoutMs =
    positiveSafeInteger(
      input.limits.timeoutMs,
      "limits.timeoutMs",
    );

  if (
    normalized.metadata.inputCharacters >
    maxInputCharacters
  ) {
    throw new Error(
      "metadata.inputCharacters must not exceed limits.maxInputCharacters",
    );
  }

  const payload = {
    version: 1,
    workspaceId: normalized.workspaceId,
    productionRunId:
      normalized.productionRunId,
    provider: normalized.providerName,
    family: normalized.metadata.family,
    sku: normalized.metadata.sku,
    operation: normalized.operation,
    correlationId:
      normalized.metadata.correlationId,
    generationId:
      normalized.metadata.generationId,
    scriptVersionId:
      normalized.metadata.scriptVersionId,
    voiceConfig: {
      version:
        normalized.metadata.voiceConfigVersion,
      hash:
        normalized.metadata.voiceConfigHash,
    },
    ssmlHash: normalized.metadata.ssmlHash,
    attempt: {
      number:
        normalized.metadata.attemptNumber,
      maximum:
        normalized.metadata.maxAttempts,
    },
    limits: {
      maxInputCharacters,
      maxAudioBytes,
      timeoutMs,
    },
    policies: {
      counting: {
        id:
          normalized.metadata.countingPolicyId,
        version:
          normalized.metadata.countingPolicyVersion,
        hash:
          normalized.metadata.countingPolicyHash,
      },
      pricing: {
        id:
          normalized.metadata.pricingPolicyId,
        version:
          normalized.metadata.pricingPolicyVersion,
        hash:
          normalized.metadata.pricingPolicyHash,
      },
      quota: {
        id:
          normalized.metadata.quotaPolicyId,
        version:
          normalized.metadata.quotaPolicyVersion,
        hash:
          normalized.metadata.quotaPolicyHash,
      },
    },
    usageExpectation: {
      inputCharacters:
        normalized.metadata.inputCharacters,
      billableCharacters:
        normalized.metadata.billableCharacters,
    },
  };

  return createHash("sha256")
    .update(
      canonicalizeJsonValue(payload),
      "utf8",
    )
    .digest("hex");
}