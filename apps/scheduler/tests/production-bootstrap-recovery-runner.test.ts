import assert from "node:assert/strict";
import test from "node:test";

import type {
  RecoverProductionBootstrapsInput,
  RecoverProductionBootstrapsResult,
} from "@mediapilot/application";

import {
  ProductionBootstrapRecoveryRunner,
  type ProductionBootstrapRecoveryExecutor,
} from "../src/index.js";

class SinglePassExecutor
  implements ProductionBootstrapRecoveryExecutor {
  public readonly inputs:
    RecoverProductionBootstrapsInput[] = [];

  public async execute(
    input: RecoverProductionBootstrapsInput,
  ): Promise<RecoverProductionBootstrapsResult> {
    this.inputs.push(input);

    return {
      selectedCount: 1,
      bootstrappedCount: 1,
      failures: [],
    };
  }
}

test("the bootstrap runner reconstructs missing runtimes from PostgreSQL", async () => {
  const executor = new SinglePassExecutor();
  const controller = new AbortController();
  const results: RecoverProductionBootstrapsResult[] = [];
  const runner = new ProductionBootstrapRecoveryRunner(
    executor,
    {
      batchSize: 15,
      pollIntervalMs: 1000,
      onResult: (result) => {
        results.push(result);
        controller.abort();
      },
      sleep: async () => undefined,
    },
  );

  await runner.run(controller.signal);

  assert.deepEqual(executor.inputs, [{ batchSize: 15 }]);
  assert.deepEqual(results, [{
    selectedCount: 1,
    bootstrappedCount: 1,
    failures: [],
  }]);
});
