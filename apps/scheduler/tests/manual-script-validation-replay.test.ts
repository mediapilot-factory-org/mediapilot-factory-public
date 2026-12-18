import assert from "node:assert/strict";
import test from "node:test";

import type {
  FindProductionScriptProviderRunsInput,
  ProductionScriptProviderRunEvidence,
  ProductionScriptProviderRunReader,
} from "@mediapilot/application";

import {
  createManualScriptValidationReplayReader,
} from "../src/handlers/manual-script-validation-replay.js";

const base: ProductionScriptProviderRunEvidence = Object.freeze({
  id: "provider-run-1",
  workspaceId: "workspace-1",
  providerType: "LLM",
  operation: "script.generate-version",
  status: "FAILED",
  errorClassification: "VALIDATION",
  correlationId: "correlation-1",
  inputHash: "a".repeat(64),
  promptVersionId: "prompt-version-1",
});

function reader(
  runs: readonly ProductionScriptProviderRunEvidence[],
): ProductionScriptProviderRunReader {
  return {
    async findById(providerRunId: string) {
      return runs.find((run) => run.id === providerRunId) ?? null;
    },
    async findForGeneration(
      _input: FindProductionScriptProviderRunsInput,
    ) {
      return runs;
    },
  };
}

const query: FindProductionScriptProviderRunsInput = {
  workspaceId: "workspace-1",
  correlationId: "correlation-1",
  promptVersionId: "prompt-version-1",
};

test("automatic execution preserves FAILED VALIDATION as non-retryable evidence", async () => {
  const delegate = reader([base]);
  const adapted = createManualScriptValidationReplayReader(
    delegate,
    false,
  );

  assert.equal(adapted, delegate);
  assert.deepEqual(await adapted.findForGeneration(query), [base]);
});

test("manual retry exposes only FAILED VALIDATION as replayable lineage", async () => {
  const validation = base;
  const transient = Object.freeze({
    ...base,
    id: "provider-run-2",
    errorClassification: "TRANSIENT",
  });
  const auth = Object.freeze({
    ...base,
    id: "provider-run-3",
    errorClassification: "AUTH",
  });
  const unknown = Object.freeze({
    ...base,
    id: "provider-run-4",
    status: "UNKNOWN" as const,
    errorClassification: "UNKNOWN_RESULT",
  });
  const started = Object.freeze({
    ...base,
    id: "provider-run-5",
    status: "STARTED" as const,
    errorClassification: null,
  });

  const delegate = reader([
    validation,
    transient,
    auth,
    unknown,
    started,
  ]);
  const adapted = createManualScriptValidationReplayReader(
    delegate,
    true,
  );

  const runs = await adapted.findForGeneration(query);

  assert.equal(runs.length, 5);
  assert.equal(runs[0]?.status, "FAILED");
  assert.equal(runs[0]?.errorClassification, "TRANSIENT");
  assert.equal(runs[1], transient);
  assert.equal(runs[2], auth);
  assert.equal(runs[3], unknown);
  assert.equal(runs[4], started);

  assert.equal(validation.errorClassification, "VALIDATION");
  assert.equal(await adapted.findById(validation.id), validation);
});
