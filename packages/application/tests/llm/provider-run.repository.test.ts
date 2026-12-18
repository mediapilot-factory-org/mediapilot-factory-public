import assert from "node:assert/strict";
import test from "node:test";

import {
  createLLMGenerationRequest,
} from "../../src/llm/llm-provider.js";
import {
  computeLLMRequestFingerprint,
  type LLMProviderIdentity,
} from "../../src/llm/provider-run.repository.js";

interface RequestOverrides {
  readonly userInstruction?: string;
  readonly attemptNumber?: number;
  readonly parse?: (value: unknown) => string;
}

const identity: LLMProviderIdentity =
  Object.freeze({
    provider: "Z.AI",
    model: "GLM 5.2",
  });

function request(
  overrides: RequestOverrides = {},
) {
  return createLLMGenerationRequest({
    prompt: {
      systemInstruction:
        "Return valid structured output.",
      userInstruction:
        overrides.userInstruction ??
        "Create the initial Script.",
    },
    outputSchema: {
      name: "script-output-v1",
      version: 1,
      parse:
        overrides.parse ??
        ((value: unknown) => String(value)),
    },
    limits: {
      maxInputTokens: 8_000,
      maxOutputTokens: 2_000,
      timeoutMs: 30_000,
      attemptNumber:
        overrides.attemptNumber ?? 1,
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

test(
  "creates a deterministic lowercase SHA-256 fingerprint",
  () => {
    const first =
      computeLLMRequestFingerprint(
        request(),
        identity,
      );

    const second =
      computeLLMRequestFingerprint(
        request(),
        identity,
      );

    assert.equal(first, second);
    assert.match(first, /^[a-f0-9]{64}$/);
  },
);

test(
  "changes the fingerprint when the physical prompt changes",
  () => {
    const initial =
      computeLLMRequestFingerprint(
        request(),
        identity,
      );

    const repair =
      computeLLMRequestFingerprint(
        request({
          userInstruction:
            "Repair the invalid Script output.",
        }),
        identity,
      );

    assert.notEqual(initial, repair);
  },
);

test(
  "changes the fingerprint for another physical attempt",
  () => {
    const first =
      computeLLMRequestFingerprint(
        request({ attemptNumber: 1 }),
        identity,
      );

    const second =
      computeLLMRequestFingerprint(
        request({ attemptNumber: 2 }),
        identity,
      );

    assert.notEqual(first, second);
  },
);

test(
  "changes the fingerprint for another provider or model",
  () => {
    const baseline =
      computeLLMRequestFingerprint(
        request(),
        identity,
      );

    const providerChanged =
      computeLLMRequestFingerprint(
        request(),
        {
          provider: "OTHER",
          model: "GLM 5.2",
        },
      );

    const modelChanged =
      computeLLMRequestFingerprint(
        request(),
        {
          provider: "Z.AI",
          model: "OTHER",
        },
      );

    assert.notEqual(
      baseline,
      providerChanged,
    );

    assert.notEqual(
      baseline,
      modelChanged,
    );
  },
);

test(
  "does not fingerprint executable parser implementation",
  () => {
    const first =
      computeLLMRequestFingerprint(
        request({
          parse: (value: unknown) =>
            String(value),
        }),
        identity,
      );

    const second =
      computeLLMRequestFingerprint(
        request({
          parse: () => "different-result",
        }),
        identity,
      );

    assert.equal(first, second);
  },
);
