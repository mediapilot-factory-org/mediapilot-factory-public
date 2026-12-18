import assert from "node:assert/strict";
import test from "node:test";

import type {
  RecoverStoryApprovedKickoffsInput,
  RecoverStoryApprovedKickoffsResult,
} from "@mediapilot/application";

import {
  StoryApprovedKickoffRecoveryRunner,
  type StoryApprovedKickoffRecoveryExecutor,
} from "../src/index.js";

class SinglePassExecutor
  implements StoryApprovedKickoffRecoveryExecutor {
  public readonly inputs:
    RecoverStoryApprovedKickoffsInput[] = [];

  public async execute(
    input: RecoverStoryApprovedKickoffsInput,
  ): Promise<RecoverStoryApprovedKickoffsResult> {
    this.inputs.push(input);

    return {
      selectedCount: 1,
      receivedCount: 1,
      failures: [],
    };
  }
}

test("the recovery runner reconstructs kickoff receipt work from PostgreSQL", async () => {
  const executor = new SinglePassExecutor();
  const controller = new AbortController();
  const results: RecoverStoryApprovedKickoffsResult[] = [];

  const runner =
    new StoryApprovedKickoffRecoveryRunner(
      executor,
      {
        batchSize: 25,
        pollIntervalMs: 1000,
        onResult: (result) => {
          results.push(result);
          controller.abort();
        },
        sleep: async () => undefined,
      },
    );

  await runner.run(controller.signal);

  assert.deepEqual(executor.inputs, [{ batchSize: 25 }]);
  assert.deepEqual(results, [{
    selectedCount: 1,
    receivedCount: 1,
    failures: [],
  }]);
});
