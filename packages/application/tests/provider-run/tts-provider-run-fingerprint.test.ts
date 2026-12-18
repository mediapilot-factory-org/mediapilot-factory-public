import assert from "node:assert/strict";
import test from "node:test";

import {
  ProviderRunContractError,
  computeTTSProviderRunFingerprint,
  type ComputeTTSProviderRunFingerprintInput,
  type TTSProviderRunMetadataV1,
} from "../../src/index.js";

const hashA = "a".repeat(64);
const hashB = "b".repeat(64);

function metadata(
  overrides: Partial<TTSProviderRunMetadataV1> = {},
): TTSProviderRunMetadataV1 {
  return {
    version: 1,
    family: "Neural2",
    sku: "FEBD-04B6-769B",
    attemptNumber: 1,
    maxAttempts: 3,
    correlationId: "correlation-1",
    generationId: "generation-1",
    scriptVersionId: "script-version-1",
    voiceConfigVersion: "voice-config-v1",
    voiceConfigHash: hashA,
    ssmlHash: hashA,
    countingPolicyId:
      "google-ssml-counting-policy-v1",
    countingPolicyVersion:
      "google-ssml-v1",
    countingPolicyHash: hashA,
    pricingPolicyId:
      "google-neural2-pricing-policy-v1",
    pricingPolicyVersion:
      "neural2-v1",
    pricingPolicyHash: hashA,
    quotaPolicyId:
      "google-neural2-monthly-quota-policy-v1",
    quotaPolicyVersion:
      "quota-v1",
    quotaPolicyHash: hashA,
    inputCharacters: 1_200,
    billableCharacters: 1_100,
    ...overrides,
  };
}

function fingerprintInput(
  overrides: Partial<
    ComputeTTSProviderRunFingerprintInput
  > = {},
): ComputeTTSProviderRunFingerprintInput {
  return {
    workspaceId: "workspace-1",
    productionRunId: "production-run-1",
    providerName: "Google",
    operation: "audio-master.synthesize",
    metadata: metadata(),
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 20_000_000,
      timeoutMs: 30_000,
    },
    ...overrides,
  };
}

test(
  "creates a deterministic lowercase TTS fingerprint",
  () => {
    const first =
      computeTTSProviderRunFingerprint(
        fingerprintInput(),
      );

    const second =
      computeTTSProviderRunFingerprint({
        ...fingerprintInput(),
        limits: {
          ...fingerprintInput().limits,
        },
        metadata: {
          ...metadata(),
        },
      });

    assert.equal(first, second);
    assert.match(first, /^[a-f0-9]{64}$/);
  },
);

test(
  "binds the fingerprint to every normative TTS dimension",
  () => {
    const baseline =
      computeTTSProviderRunFingerprint(
        fingerprintInput(),
      );

    const variants:
      ComputeTTSProviderRunFingerprintInput[] = [
        fingerprintInput({
          workspaceId: "workspace-2",
        }),
        fingerprintInput({
          productionRunId: "production-run-2",
        }),
        fingerprintInput({
          providerName: "AnotherProvider",
        }),
        fingerprintInput({
          operation: "another.operation",
        }),
        fingerprintInput({
          metadata: metadata({
            family: "AnotherFamily",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            sku: "ANOTHER-SKU",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            correlationId: "correlation-2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            generationId: "generation-2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            scriptVersionId: "script-version-2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            voiceConfigVersion:
              "voice-config-v2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            voiceConfigHash: hashB,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            ssmlHash: hashB,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            attemptNumber: 2,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            countingPolicyVersion:
              "google-ssml-v2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            pricingPolicyVersion:
              "neural2-v2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            quotaPolicyVersion:
              "quota-v2",
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            countingPolicyHash: hashB,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            pricingPolicyHash: hashB,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            quotaPolicyHash: hashB,
          }),
        }),
        fingerprintInput({
          metadata: metadata({
            billableCharacters: 1_099,
          }),
        }),
        fingerprintInput({
          limits: {
            ...fingerprintInput().limits,
            maxAudioBytes: 20_000_001,
          },
        }),
        fingerprintInput({
          limits: {
            ...fingerprintInput().limits,
            timeoutMs: 30_001,
          },
        }),
      ];

    for (const variant of variants) {
      assert.notEqual(
        computeTTSProviderRunFingerprint(variant),
        baseline,
      );
    }
  },
);

test(
  "rejects unbounded, malformed, or secret-bearing TTS inputs",
  () => {
    assert.throws(
      () =>
        computeTTSProviderRunFingerprint(
          fingerprintInput({
            limits: {
              ...fingerprintInput().limits,
              timeoutMs: 0,
            },
          }),
        ),
      /positive safe integer/,
    );

    assert.throws(
      () =>
        computeTTSProviderRunFingerprint(
          fingerprintInput({
            limits: {
              ...fingerprintInput().limits,
              maxInputCharacters: 1_000,
            },
          }),
        ),
      /must not exceed/,
    );

    assert.throws(
      () =>
        computeTTSProviderRunFingerprint(
          fingerprintInput({
            metadata: metadata({
              ssmlHash: "A".repeat(64),
            }),
          }),
        ),
      ProviderRunContractError,
    );

    const withRawSsml = {
      ...metadata(),
      ssml: "<speak>secret</speak>",
    };

    assert.throws(
      () =>
        computeTTSProviderRunFingerprint(
          fingerprintInput({
            metadata:
              withRawSsml as TTSProviderRunMetadataV1,
          }),
        ),
      ProviderRunContractError,
    );
  },
);

test(
  "does not depend on a ProviderRun identifier",
  () => {
    const input = fingerprintInput();

    assert.equal(
      "id" in input,
      false,
    );

    assert.equal(
      computeTTSProviderRunFingerprint(input),
      computeTTSProviderRunFingerprint({
        ...input,
      }),
    );
  },
);