import assert from "node:assert/strict";
import test from "node:test";

import type {
  RecoverPreS11DagProgressionInput,
  RecoverPreS11DagProgressionResult,
} from "@mediapilot/application";

import {
  PreS11DagProgressionRecoveryRunner,
  type PreS11DagProgressionRecoveryExecutor,
} from "../src/index.js";

class SinglePassExecutor
  implements PreS11DagProgressionRecoveryExecutor {
  public readonly inputs:
    RecoverPreS11DagProgressionInput[] = [];

  public async execute(
    input: RecoverPreS11DagProgressionInput,
  ): Promise<RecoverPreS11DagProgressionResult> {
    this.inputs.push(input);
    return {
      selectedCount: 1,
      progressedCount: 1,
      queuedJobCount: 2,
      terminalizedCount: 0,
      failures: [],
    };
  }
}

test("the DAG runner reconstructs ready PRE-S11 work from PostgreSQL", async () => {
  const executor = new SinglePassExecutor();
  const controller = new AbortController();
  const results: RecoverPreS11DagProgressionResult[] = [];
  const runner = new PreS11DagProgressionRecoveryRunner(
    executor,
    {
      batchSize: 20,
      pollIntervalMs: 1000,
      onResult: (result) => {
        results.push(result);
        controller.abort();
      },
      sleep: async () => undefined,
    },
  );

  await runner.run(controller.signal);

  assert.deepEqual(executor.inputs, [{ batchSize: 20 }]);
  assert.deepEqual(results, [{
    selectedCount: 1,
    progressedCount: 1,
    queuedJobCount: 2,
    terminalizedCount: 0,
    failures: [],
  }]);
});
