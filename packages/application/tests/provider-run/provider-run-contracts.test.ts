import assert from "node:assert/strict";
import test from "node:test";

import {
  ProviderRunContractError,
  createProviderRunFinalizeContract,
  createProviderRunStartContract,
} from "../../src/provider-run/provider-run-contracts.js";

const hash = "a".repeat(64);

function ttsMetadata() {
  return { version: 1, family: "Neural2", sku: "FEBD-04B6-769B", attemptNumber: 1, maxAttempts: 3, correlationId: "correlation-1", generationId: "generation-1", scriptVersionId: "script-1", voiceConfigVersion: "voice-v1", voiceConfigHash: hash, ssmlHash: hash, countingPolicyId: "google-ssml-counting-policy-v1", countingPolicyVersion: "google-ssml-v1", countingPolicyHash: hash, pricingPolicyId: "google-neural2-pricing-policy-v1", pricingPolicyVersion: "neural2-v1", pricingPolicyHash: hash, quotaPolicyId: "google-neural2-monthly-quota-policy-v1", quotaPolicyVersion: "quota-v1", quotaPolicyHash: hash, inputCharacters: 120, billableCharacters: 100 };
}

function ttsStart() {
  return { id: "provider-run-1", workspaceId: "workspace-1", productionRunId: "production-run-1", providerType: "TTS", providerName: "Google", operation: "audio-master.synthesize", requestFingerprint: hash, startedAt: new Date("2026-07-30T10:00:00.000Z"), metadata: ttsMetadata() };
}

function ttsFinalize() {
  return { id: "provider-run-1", workspaceId: "workspace-1", productionRunId: "production-run-1", providerType: "TTS", status: "SUCCEEDED", externalRequestId: "request-1", inputCharacters: 120, billableCharacters: 100, latencyMs: 250, errorClassification: null, errorCode: null, finishedAt: new Date("2026-07-30T10:00:00.250Z"), cost: { id: "cost-1", productionRunId: "production-run-1", costType: "TTS", amountMinor: 2, currency: "USD", quantity: 100, unit: "CHARACTER", status: "CONFIRMED", pricingVersion: "neural2-v1" } };
}

test("accepts an immutable bounded TTS start contract", () => {
  const result = createProviderRunStartContract(ttsStart());
  assert.equal(result.providerType, "TTS");
  assert.equal(result.metadata.ssmlHash, hash);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.metadata), true);
});

test("accepts a TTS finalization with CHARACTER cost and production run", () => {
  const result = createProviderRunFinalizeContract(ttsFinalize());
  assert.equal(result.providerType, "TTS");
  assert.equal(result.cost.costType, "TTS");
  assert.equal(result.cost.unit, "CHARACTER");
});

test("rejects raw SSML and invalid character boundaries", () => {
  const rawSsml = ttsStart();
  (rawSsml.metadata as { ssml?: string }).ssml = "<speak>secret</speak>";
  assert.throws(() => createProviderRunStartContract(rawSsml), ProviderRunContractError);
  const invalidCounts = ttsStart();
  invalidCounts.metadata.billableCharacters = 121;
  assert.throws(() => createProviderRunStartContract(invalidCounts), ProviderRunContractError);
});

test("rejects crossed TTS and LLM fields", () => {
  const missingRun = ttsStart() as { productionRunId?: string };
  delete missingRun.productionRunId;
  assert.throws(() => createProviderRunStartContract(missingRun), ProviderRunContractError);
  const tokenCost = ttsFinalize();
  (tokenCost.cost as { unit: string }).unit = "TOKEN";
  assert.throws(() => createProviderRunFinalizeContract(tokenCost), ProviderRunContractError);
  const llmWithTts = { id: "llm-1", workspaceId: "workspace-1", providerType: "LLM", providerName: "Z.AI", operation: "script.generate", requestFingerprint: hash, startedAt: new Date(), productionRunId: "must-not-exist", metadata: { version: 1, model: "GLM", attemptNumber: 1, maxAttempts: 1, correlationId: "c-1", promptVersion: "p-1", inputHash: hash } };
  assert.throws(() => createProviderRunStartContract(llmWithTts), ProviderRunContractError);
});
test("accepts the provider-neutral LLM branches", () => {
  const started = createProviderRunStartContract({
    id: "llm-provider-run-1",
    workspaceId: "workspace-1",
    providerType: "LLM",
    providerName: "Z.AI",
    operation: "script.generate",
    requestFingerprint: hash,
    startedAt: new Date("2026-07-30T10:00:00.000Z"),
    metadata: {
      version: 1,
      model: "GLM",
      attemptNumber: 1,
      maxAttempts: 2,
      correlationId: "correlation-1",
      promptVersion: "prompt-v1",
      inputHash: hash,
    },
  });

  assert.equal(started.providerType, "LLM");
  assert.equal(started.metadata.model, "GLM");

  const finalized = createProviderRunFinalizeContract({
    id: "llm-provider-run-1",
    workspaceId: "workspace-1",
    providerType: "LLM",
    status: "SUCCEEDED",
    externalRequestId: "request-1",
    inputUnits: 100,
    outputUnits: 50,
    latencyMs: 250,
    errorClassification: null,
    errorCode: null,
    finishedAt: new Date("2026-07-30T10:00:00.250Z"),
    cost: {
      id: "llm-cost-1",
      costType: "LLM",
      amountMinor: 1,
      currency: "USD",
      quantity: 150,
      unit: "TOKEN",
      status: "CONFIRMED",
      pricingVersion: "llm-pricing-v1",
    },
  });

  assert.equal(finalized.providerType, "LLM");
  assert.equal(finalized.cost.costType, "LLM");
  assert.equal(finalized.cost.unit, "TOKEN");
});

test("requires complete and valid TTS policy identities", () => {
  for (
    const field of [
      "countingPolicyId",
      "pricingPolicyId",
      "quotaPolicyId",
    ] as const
  ) {
    const input = ttsStart();
    const metadata: Record<string, unknown> = {
      ...input.metadata,
    };

    delete metadata[field];

    assert.throws(
      () => createProviderRunStartContract({
        ...input,
        metadata,
      }),
      ProviderRunContractError,
    );
  }

  const invalidHash = ttsStart();
  invalidHash.metadata.pricingPolicyHash = "A".repeat(64);

  assert.throws(
    () => createProviderRunStartContract(invalidHash),
    ProviderRunContractError,
  );

  const invalidAttempt = ttsStart();
  invalidAttempt.metadata.attemptNumber = 4;
  invalidAttempt.metadata.maxAttempts = 3;

  assert.throws(
    () => createProviderRunStartContract(invalidAttempt),
    ProviderRunContractError,
  );
});

test("rejects inherited contract fields and accessors", () => {
  const inherited = Object.create(ttsStart());

  assert.throws(
    () => createProviderRunStartContract(inherited),
    ProviderRunContractError,
  );

  let getterCalls = 0;
  const accessor = {
    ...ttsStart(),
  };

  Object.defineProperty(accessor, "providerName", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls += 1;
      return "Google";
    },
  });

  assert.throws(
    () => createProviderRunStartContract(accessor),
    ProviderRunContractError,
  );

  assert.equal(getterCalls, 0);
});

test("rejects divergent TTS cost evidence", () => {
  const mismatchedProductionRun = ttsFinalize();
  mismatchedProductionRun.cost.productionRunId =
    "another-production-run";

  assert.throws(
    () => createProviderRunFinalizeContract(
      mismatchedProductionRun,
    ),
    ProviderRunContractError,
  );

  const wrongCostType = ttsFinalize();

  assert.throws(
    () => createProviderRunFinalizeContract({
      ...wrongCostType,
      cost: {
        ...wrongCostType.cost,
        costType: "LLM",
      },
    }),
    ProviderRunContractError,
  );
});