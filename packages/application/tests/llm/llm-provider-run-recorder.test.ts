import assert from "node:assert/strict";
import test from "node:test";

import {
  LLMProviderError,
  LLMProviderRunRecorder,
  createLLMGenerationRequest,
  llmPricingPolicyMismatchCode,
  type FinalizeProviderRunInput,
  type LLMGenerationResult,
  type LLMPricingPolicyV1,
  type ProviderRunRepository,
  type StartProviderRunInput,
} from "../../src/index.js";

const pricingPolicy:
  LLMPricingPolicyV1 = {
    version: 1,
    pricingVersion: "test-glm-v1",
    provider: "Z.AI",
    model: "GLM 5.2",
    currency: "USD",
    effectiveFrom:
      "2026-07-23T00:00:00.000Z",
    inputPriceMinorPerMillionTokens: 100,
    outputPriceMinorPerMillionTokens: 200,
    rounding: "CEIL_TOTAL_TO_MINOR",
  };

const providerIdentity = Object.freeze({
  provider: "Z.AI",
  model: "GLM 5.2",
});

class CapturingProviderRunRepository
  implements ProviderRunRepository {
  public readonly starts:
    StartProviderRunInput[] = [];

  public readonly finalizations:
    FinalizeProviderRunInput[] = [];

  public async start(
    input: StartProviderRunInput,
  ): Promise<void> {
    this.starts.push(input);
  }

  public async finalize(
    input: FinalizeProviderRunInput,
  ): Promise<void> {
    this.finalizations.push(input);
  }
}

function request() {
  return createLLMGenerationRequest({
    prompt: {
      systemInstruction:
        "Return structured output.",
      userInstruction:
        "Create the Script.",
    },
    outputSchema: {
      name: "script-output-v1",
      version: 1,
      parse: (value: unknown) =>
        String(value),
    },
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens: 2_000,
      timeoutMs: 30_000,
      attemptNumber: 1,
      maxAttempts: 3,
    },
    trace: {
      operationName:
        "script.generate-version",
      correlationId:
        "correlation-1",
      inputHash:
        "a".repeat(64),
      promptVersion:
        "prompt-version-1",
    },
  });
}

function result(
  overrides: Partial<
    LLMGenerationResult<string>
  > = {},
): LLMGenerationResult<string> {
  return {
    output: "valid",
    usage: {
      inputTokens: 100,
      outputTokens: 200,
    },
    metadata: {
      provider: "Z.AI",
      model: "GLM 5.2",
      providerRequestId: "request-1",
    },
    ...overrides,
  };
}

function dependencies() {
  const repository =
    new CapturingProviderRunRepository();

  const ids = [
    "provider-run-1",
    "cost-entry-1",
  ];

  const dates = [
    new Date("2026-07-23T10:00:00.000Z"),
    new Date("2026-07-23T10:00:00.250Z"),
  ];

  const recorder =
    new LLMProviderRunRecorder(
      repository,
      pricingPolicy,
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
    repository,
    recorder,
  };
}

test(
  "persists STARTED before returning the run handle",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    assert.equal(
      started.id,
      "provider-run-1",
    );

    assert.equal(
      repository.starts.length,
      1,
    );

    assert.deepEqual(
      repository.starts[0]?.metadata,
      {
        version: 1,
        model: "GLM 5.2",
        attemptNumber: 1,
        maxAttempts: 3,
        correlationId: "correlation-1",
        promptVersion:
          "prompt-version-1",
        inputHash:
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    );

    assert.match(
      repository.starts[0]
        ?.requestFingerprint ?? "",
      /^[a-f0-9]{64}$/,
    );
  },
);

test(
  "finalizes successful exact usage and confirmed cost",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    await recorder.finalizeSuccess(
      started,
      result(),
    );

    assert.deepEqual(
      repository.finalizations[0],
      {
        id: "provider-run-1",
        workspaceId: "workspace-1",
        providerType: "LLM",
        status: "SUCCEEDED",
        externalRequestId: "request-1",
        inputUnits: 100,
        outputUnits: 200,
        latencyMs: 250,
        errorClassification: null,
        errorCode: null,
        finishedAt:
          new Date(
            "2026-07-23T10:00:00.250Z",
          ),
        cost: {
          id: "cost-entry-1",
          costType: "LLM",
          amountMinor: 1,
          currency: "USD",
          quantity: 300,
          unit: "TOKEN",
          status: "CONFIRMED",
          pricingVersion:
            "test-glm-v1",
        },
      },
    );
  },
);

test(
  "estimates the bounded cost when provider usage is unavailable",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    await recorder.finalizeFailure(
      started,
      new LLMProviderError({
        classification: "TRANSIENT",
        code: "PROVIDER_TIMEOUT",
        message: "Provider timed out.",
      }),
    );

    const finalization =
      repository.finalizations[0];

    assert.equal(
      finalization?.status,
      "FAILED",
    );

    assert.equal(
      finalization?.inputUnits,
      null,
    );

    assert.equal(
      finalization?.outputUnits,
      null,
    );

    assert.equal(
      finalization?.cost.quantity,
      10_000,
    );

    assert.equal(
      finalization?.cost.status,
      "ESTIMATED",
    );

    assert.equal(
      finalization?.cost.amountMinor,
      2,
    );
  },
);

test(
  "retains UNKNOWN_RESULT as an explicit ProviderRun status",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    await recorder.finalizeFailure(
      started,
      new LLMProviderError({
        classification:
          "UNKNOWN_RESULT",
        code:
          "PROVIDER_RESULT_UNKNOWN",
        message:
          "The provider result is unknown.",
      }),
    );

    assert.equal(
      repository.finalizations[0]
        ?.status,
      "UNKNOWN",
    );
  },
);

test(
  "uses confirmed usage for a locally invalid output",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    await recorder.finalizeFailure(
      started,
      new LLMProviderError({
        classification: "VALIDATION",
        code:
          "LLM_OUTPUT_VALIDATION_FAILED",
        message:
          "Local output validation failed.",
      }),
      result(),
    );

    const finalization =
      repository.finalizations[0];

    assert.equal(
      finalization?.status,
      "FAILED",
    );

    assert.equal(
      finalization?.inputUnits,
      100,
    );

    assert.equal(
      finalization?.outputUnits,
      200,
    );

    assert.equal(
      finalization?.cost.status,
      "CONFIRMED",
    );
  },
);

test(
  "records a mismatched result as failed and estimated",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    const started = await recorder.start(
      "workspace-1",
      request(),
      providerIdentity,
    );

    await assert.rejects(
      recorder.finalizeSuccess(
        started,
        result({
          metadata: {
            provider: "OTHER",
            model: "other-model",
            providerRequestId:
              "request-mismatch",
          },
        }),
      ),
      (error: unknown) =>
        error instanceof Error &&
        "code" in error &&
        error.code ===
          llmPricingPolicyMismatchCode,
    );

    const finalization =
      repository.finalizations[0];

    assert.equal(
      finalization?.status,
      "FAILED",
    );

    assert.equal(
      finalization?.externalRequestId,
      "request-mismatch",
    );

    assert.equal(
      finalization?.cost.status,
      "ESTIMATED",
    );

    assert.equal(
      finalization?.errorCode,
      llmPricingPolicyMismatchCode,
    );
  },
);

test(
  "rejects a pricing identity mismatch before persistence",
  async () => {
    const {
      repository,
      recorder,
    } = dependencies();

    await assert.rejects(
      recorder.start(
        "workspace-1",
        request(),
        {
          provider: "OTHER",
          model: "other-model",
        },
      ),
      (error: unknown) =>
        error instanceof Error &&
        "code" in error &&
        error.code ===
          llmPricingPolicyMismatchCode,
    );

    assert.equal(
      repository.starts.length,
      0,
    );

    assert.equal(
      repository.finalizations.length,
      0,
    );
  },
);
