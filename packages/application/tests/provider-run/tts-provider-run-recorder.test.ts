import assert from "node:assert/strict";
import test from "node:test";

import {
  TTSProviderRunRecorder,
  TTSProviderRunReconciliationError,
  TTSProviderRunValidationError,
  type ExecuteMeasuredTTSInput,
  type FinalizeTTSProviderRunFinancialInput,
  type TTSProviderRunFinancialEvidence,
  type TTSProviderRunRepository,
} from "../../src/provider-run/tts-provider-run-recorder.js";
import {
  countGoogleSsmlBillableCharacters,
  officialGoogleNeural2SsmlBillingPolicyV1,
} from "../../src/tts/google-ssml-billing-policy.js";
import {
  officialGoogleNeural2TtsPricingPolicyV1,
} from "../../src/tts/tts-pricing-policy.js";
import {
  officialGoogleNeural2TtsQuotaPolicyV1,
} from "../../src/tts/tts-quota-policy.js";
import {
  createVoiceSynthesisRequest,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "../../src/voice/voice-provider.js";
import {
  VoiceProviderError,
} from "../../src/voice/voice-provider-error.js";
import type {
  TTSProviderRunStartInput,
} from "../../src/provider-run/provider-run-contracts.js";

const ssml =
  '<speak>Bonjour <mark name="m1"/>Monde</speak>';

const ssmlHash = "a".repeat(64);
const voiceConfigHash = "b".repeat(64);

function request(): VoiceSynthesisRequest {
  return createVoiceSynthesisRequest({
    input: {
      kind: "SSML",
      content: ssml,
    },
    config: {
      version: "voice-config-v1",
      profileKey: "fr-neural2-f",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
    },
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 20_000_000,
      timeoutMs: 30_000,
      attemptNumber: 1,
      maxAttempts: 3,
    },
    trace: {
      operationName:
        "audio-master.synthesize",
      correlationId: "correlation-1",
      inputHash: ssmlHash,
      scriptVersionId: "script-version-1",
      voiceConfigVersion:
        "voice-config-v1",
    },
  });
}

function successfulResult(
  provider = "GOOGLE",
): VoiceSynthesisResult {
  const counts =
    countGoogleSsmlBillableCharacters(
      ssml,
      officialGoogleNeural2SsmlBillingPolicyV1,
    );

  return {
    audio: {
      bytes: new Uint8Array([1, 2, 3]),
      encoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
      durationMs: 1_000,
    },
    timepoints: [],
    usage: {
      inputCharacters:
        counts.inputCharacters,
      billableCharacters:
        counts.billableCharacters,
    },
    metadata: {
      provider,
      providerRequestId: "request-1",
    },
  };
}

function executionInput(
  overrides: Partial<ExecuteMeasuredTTSInput> = {},
): ExecuteMeasuredTTSInput {
  return {
    workspaceId: "workspace-1",
    productionRunId: "production-run-1",
    generationId: "generation-1",
    voiceConfigHash,
    request: request(),
    providerIdentity: {
      providerName: "GOOGLE",
      family: "NEURAL2",
      sku: "FEBD-04B6-769B",
    },
    billingPolicy:
      officialGoogleNeural2SsmlBillingPolicyV1,
    pricingPolicy:
      officialGoogleNeural2TtsPricingPolicyV1,
    quotaPolicy:
      officialGoogleNeural2TtsQuotaPolicyV1,
    quota: {
      quotaScopeKey: "google-billing-scope-1",
      quotaPeriod: "2026-07",
      scopeAuthority: "DEDICATED",
    },
    ...overrides,
  };
}

function financialEvidence(
  input: FinalizeTTSProviderRunFinancialInput,
): TTSProviderRunFinancialEvidence {
  const chargeable =
    BigInt(input.chargeableCharacters);

  return {
    providerRunId: input.id,
    costLedgerEntryId:
      input.costLedgerEntryId,
    productionRunId:
      input.productionRunId,
    terminalStatus: input.status,
    costStatus: input.costStatus,
    chargeableCharacters:
      chargeable.toString(),
    freeCharacters:
      chargeable.toString(),
    paidCharacters: "0",
    quotaRemainingBefore: "1000000",
    quotaRemainingAfter:
      (1_000_000n - chargeable).toString(),
    amountMinor: "0",
    currency:
      input.pricingPolicy.currency,
    pricingPolicyId:
      input.pricingPolicy.id,
    pricingPolicyHash:
      input.pricingPolicy.contentHash,
    quotaPolicyId:
      input.quotaPolicy.id,
    quotaPolicyHash:
      input.quotaPolicy.contentHash,
    quotaScopeKey:
      input.quotaScopeKey,
    quotaPeriod:
      input.quotaPeriod,
  };
}

class FakeRepository
implements TTSProviderRunRepository {
  public startInput:
    TTSProviderRunStartInput | null = null;

  public finalizeInput:
    FinalizeTTSProviderRunFinancialInput | null =
      null;

  public failStart = false;
  public failFinalize = false;

  public evidenceFactory:
    (
      (
        input:
          FinalizeTTSProviderRunFinancialInput,
      ) => TTSProviderRunFinancialEvidence
    ) | null = null;

  public constructor(
    private readonly events: string[],
  ) {}

  public async start(
    input: TTSProviderRunStartInput,
  ): Promise<void> {
    this.events.push("start");

    if (this.failStart) {
      throw new Error("START_FAILED");
    }

    this.startInput = input;
  }

  public async finalize(
    input: FinalizeTTSProviderRunFinancialInput,
  ): Promise<TTSProviderRunFinancialEvidence> {
    this.events.push("finalize");

    if (this.failFinalize) {
      throw new Error("FINALIZE_FAILED");
    }

    this.finalizeInput = input;

    return this.evidenceFactory?.(input) ??
      financialEvidence(input);
  }
}

class FakeProvider implements VoiceProvider {
  public calls = 0;
  public result: VoiceSynthesisResult =
    successfulResult();
  public failure: unknown = null;

  public constructor(
    private readonly events: string[],
  ) {}

  public async synthesize(
    _request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    this.events.push("provider");
    this.calls += 1;

    if (this.failure !== null) {
      throw this.failure;
    }

    return this.result;
  }
}

function dependencies() {
  const events: string[] = [];
  const repository =
    new FakeRepository(events);
  const provider =
    new FakeProvider(events);

  const ids = [
    "provider-run-1",
    "cost-entry-1",
  ];

  const dates = [
    new Date("2026-07-30T15:00:00.000Z"),
    new Date("2026-07-30T15:00:00.250Z"),
  ];

  const recorder =
    new TTSProviderRunRecorder(
      repository,
      provider,
      {
        createId: () => {
          const id = ids.shift();

          if (id === undefined) {
            throw new Error(
              "Unexpected ID request",
            );
          }

          return id;
        },
        now: () => {
          const date = dates.shift();

          if (date === undefined) {
            throw new Error(
              "Unexpected clock request",
            );
          }

          return date;
        },
      },
    );

  return {
    events,
    repository,
    provider,
    recorder,
  };
}

test(
  "persists STARTED before the physical VoiceProvider call",
  async () => {
    const {
      events,
      repository,
      provider,
      recorder,
    } = dependencies();

    const output = await recorder.execute(
      executionInput(),
    );

    assert.deepEqual(
      events,
      ["start", "provider", "finalize"],
    );

    assert.equal(provider.calls, 1);
    assert.equal(
      output.providerRunId,
      "provider-run-1",
    );

    assert.equal(
      output.costLedgerEntryId,
      "cost-entry-1",
    );

    assert.equal(
      repository.startInput
        ?.providerType,
      "TTS",
    );

    assert.equal(
      repository.startInput
        ?.metadata.family,
      "NEURAL2",
    );

    assert.equal(
      "ssml" in
        (repository.startInput
          ?.metadata ?? {}),
      false,
    );

    assert.equal(
      "content" in
        (repository.startInput
          ?.metadata ?? {}),
      false,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "SUCCEEDED",
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "CONFIRMED",
    );

    assert.equal(
      repository.finalizeInput?.latencyMs,
      250,
    );
  },
);

test(
  "marks a shared quota allocation as ESTIMATED",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    await recorder.execute(
      executionInput({
        quota: {
          quotaScopeKey:
            "shared-google-scope",
          quotaPeriod: "2026-07",
          scopeAuthority: "SHARED",
        },
      }),
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "ESTIMATED",
    );
  },
);

test(
  "never calls the provider when STARTED persistence fails",
  async () => {
    const {
      events,
      repository,
      provider,
      recorder,
    } = dependencies();

    repository.failStart = true;

    await assert.rejects(
      recorder.execute(executionInput()),
      /START_FAILED/,
    );

    assert.equal(provider.calls, 0);
    assert.deepEqual(events, ["start"]);
    assert.equal(
      repository.finalizeInput,
      null,
    );
  },
);

test(
  "finalizes a transient provider failure with conservative estimated usage",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    const failure =
      new VoiceProviderError({
        classification: "TRANSIENT",
        code: "VOICE_TIMEOUT",
        message: "Voice provider timed out.",
      });

    provider.failure = failure;

    await assert.rejects(
      recorder.execute(executionInput()),
      (error: unknown) => error === failure,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "FAILED",
    );

    assert.equal(
      repository.finalizeInput
        ?.inputCharacters,
      null,
    );

    assert.equal(
      repository.finalizeInput
        ?.billableCharacters,
      null,
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "ESTIMATED",
    );

    assert.equal(
      repository.finalizeInput
        ?.errorClassification,
      "TRANSIENT",
    );

    assert.equal(
      repository.finalizeInput?.errorCode,
      "VOICE_TIMEOUT",
    );
  },
);

test(
  "retains UNKNOWN_RESULT as an UNKNOWN ProviderRun",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    const failure =
      new VoiceProviderError({
        classification: "UNKNOWN_RESULT",
        code: "VOICE_RESULT_UNKNOWN",
        message:
          "The external result is unknown.",
      });

    provider.failure = failure;

    await assert.rejects(
      recorder.execute(executionInput()),
      (error: unknown) => error === failure,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "UNKNOWN",
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "ESTIMATED",
    );
  },
);

test(
  "requires reconciliation when financial finalization fails after the provider call",
  async () => {
    const {
      events,
      repository,
      provider,
      recorder,
    } = dependencies();

    repository.failFinalize = true;

    await assert.rejects(
      recorder.execute(executionInput()),
      TTSProviderRunReconciliationError,
    );

    assert.equal(provider.calls, 1);

    assert.deepEqual(
      events,
      ["start", "provider", "finalize"],
    );
  },
);

test(
  "finalizes exact consumed usage before rejecting a mismatched provider identity",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    provider.result =
      successfulResult("OTHER");

    await assert.rejects(
      recorder.execute(executionInput()),
      TTSProviderRunValidationError,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "FAILED",
    );

    assert.notEqual(
      repository.finalizeInput
        ?.inputCharacters,
      null,
    );

    assert.notEqual(
      repository.finalizeInput
        ?.billableCharacters,
      null,
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "CONFIRMED",
    );
  },
);

test(
  "rejects policy and identity divergence before persistence or provider access",
  async () => {
    const {
      events,
      provider,
      recorder,
    } = dependencies();

    await assert.rejects(
      recorder.execute(
        executionInput({
          providerIdentity: {
            providerName: "GOOGLE",
            family: "OTHER",
            sku: "FEBD-04B6-769B",
          },
        }),
      ),
      TTSProviderRunValidationError,
    );

    assert.deepEqual(events, []);
    assert.equal(provider.calls, 0);
  },
);
test(
  "finalizes conservatively when the provider returns a malformed result",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    let usageGetterCalls = 0;

    const malformedResult: Record<
      string,
      unknown
    > = {
      metadata: {
        provider: "GOOGLE",
      },
    };

    Object.defineProperty(
      malformedResult,
      "usage",
      {
        enumerable: true,
        get() {
          usageGetterCalls += 1;
          throw new Error(
            "The recorder must not execute provider accessors.",
          );
        },
      },
    );

    provider.result =
      malformedResult as unknown as
        VoiceSynthesisResult;

    await assert.rejects(
      recorder.execute(executionInput()),
      TTSProviderRunValidationError,
    );

    assert.equal(usageGetterCalls, 0);

    assert.equal(
      repository.finalizeInput?.status,
      "FAILED",
    );

    assert.equal(
      repository.finalizeInput
        ?.inputCharacters,
      null,
    );

    assert.equal(
      repository.finalizeInput
        ?.billableCharacters,
      null,
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "ESTIMATED",
    );

    assert.equal(
      repository.finalizeInput
        ?.errorClassification,
      "VALIDATION",
    );
  },
);

test(
  "preserves a typed provider failure across a runtime package boundary",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    const failure = Object.assign(
      new Error("Do not persist raw provider messages."),
      {
        name: "VoiceProviderError",
        classification: "VALIDATION",
        code: "GOOGLE_TTS_REQUEST_REJECTED",
      },
    );

    assert.equal(
      failure instanceof VoiceProviderError,
      false,
    );

    provider.failure = failure;

    await assert.rejects(
      recorder.execute(executionInput()),
      (error: unknown) => error === failure,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "FAILED",
    );

    assert.equal(
      repository.finalizeInput
        ?.errorClassification,
      "VALIDATION",
    );

    assert.equal(
      repository.finalizeInput?.errorCode,
      "GOOGLE_TTS_REQUEST_REJECTED",
    );
  },
);

test(
  "preserves a typed AudioMaster failure across a runtime package boundary",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    const failure = Object.assign(
      new Error("Do not persist raw audio validation messages."),
      {
        name: "AudioMasterError",
        code: "AUDIO_MASTER_WAV_INVALID",
      },
    );

    provider.failure = failure;

    await assert.rejects(
      recorder.execute(executionInput()),
      (error: unknown) => error === failure,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "UNKNOWN",
    );

    assert.equal(
      repository.finalizeInput
        ?.errorClassification,
      "UNKNOWN_RESULT",
    );

    assert.equal(
      repository.finalizeInput?.errorCode,
      "AUDIO_MASTER_WAV_INVALID",
    );
  },
);

test(
  "records an untyped provider exception as UNKNOWN_RESULT",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    const failure =
      new Error("Raw SDK failure");

    provider.failure = failure;

    await assert.rejects(
      recorder.execute(executionInput()),
      (error: unknown) => error === failure,
    );

    assert.equal(
      repository.finalizeInput?.status,
      "UNKNOWN",
    );

    assert.equal(
      repository.finalizeInput
        ?.costStatus,
      "ESTIMATED",
    );

    assert.equal(
      repository.finalizeInput
        ?.errorClassification,
      "UNKNOWN_RESULT",
    );

    assert.equal(
      repository.finalizeInput?.errorCode,
      "TTS_PROVIDER_UNTYPED_ERROR",
    );
  },
);

test(
  "rejects financial evidence with an incorrect rounded amount",
  async () => {
    const {
      repository,
      provider,
      recorder,
    } = dependencies();

    repository.evidenceFactory =
      (
        input:
          FinalizeTTSProviderRunFinancialInput,
      ) => ({
        ...financialEvidence(input),
        amountMinor: "1",
      });

    await assert.rejects(
      recorder.execute(executionInput()),
      TTSProviderRunReconciliationError,
    );

    assert.equal(provider.calls, 1);

    assert.equal(
      repository.finalizeInput?.status,
      "SUCCEEDED",
    );
  },
);

test("validated pricing policy reaches the repository before any TTS provider dispatch", async () => {
  const { provider, recorder, repository } = dependencies();
  const originalStart = repository.start.bind(repository);
  repository.start = async (...args: Parameters<TTSProviderRunRepository["start"]>) => {
    assert.deepEqual(args[1], officialGoogleNeural2TtsPricingPolicyV1);
    await originalStart(args[0]);
  };
  await recorder.execute(executionInput());
  assert.equal(provider.calls, 1);
});
