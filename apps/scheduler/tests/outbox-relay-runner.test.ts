import assert from "node:assert/strict";
import test from "node:test";

import type {
  RelayOutboxBatchInput,
  RelayOutboxBatchResult,
} from "@mediapilot/application";

import {
  OutboxRelayRunner,
  type OutboxBatchExecutor,
} from "../src/index.js";

class FakeBatchExecutor
  implements OutboxBatchExecutor {
  public readonly inputs:
    RelayOutboxBatchInput[] = [];

  public results:
    RelayOutboxBatchResult[] = [];

  public errors: unknown[] = [];

  public async execute(
    input: RelayOutboxBatchInput,
  ): Promise<RelayOutboxBatchResult> {
    this.inputs.push(input);

    const error = this.errors.shift();

    if (error !== undefined) {
      throw error;
    }

    return (
      this.results.shift() ?? {
        claimedCount: 0,
        publishedCount: 0,
        failedCount: 0,
      }
    );
  }
}

test(
  "the runner repeatedly executes Relay batches",
  async () => {
    const executor =
      new FakeBatchExecutor();

    executor.results = [
      {
        claimedCount: 1,
        publishedCount: 1,
        failedCount: 0,
      },
    ];

    const abortController =
      new AbortController();

    const observedResults:
      RelayOutboxBatchResult[] = [];

    const runner =
      new OutboxRelayRunner(
        executor,
        {
          relayId: "relay-test",
          batchSize: 25,
          lockDurationMs: 60_000,
          pollIntervalMs: 1,

          onResult: (result) => {
            observedResults.push(result);
            abortController.abort();
          },
        },
      );

    await runner.run(
      abortController.signal,
    );

    assert.deepEqual(
      executor.inputs,
      [
        {
          relayId: "relay-test",
          batchSize: 25,
          lockDurationMs: 60_000,
        },
      ],
    );

    assert.deepEqual(
      observedResults,
      [
        {
          claimedCount: 1,
          publishedCount: 1,
          failedCount: 0,
        },
      ],
    );
  },
);

test(
  "the runner reports an error and continues",
  async () => {
    const executor =
      new FakeBatchExecutor();

    executor.errors = [
      new Error("Injected batch failure"),
    ];

    executor.results = [
      {
        claimedCount: 1,
        publishedCount: 1,
        failedCount: 0,
      },
    ];

    const abortController =
      new AbortController();

    const observedErrors:
      unknown[] = [];

    const runner =
      new OutboxRelayRunner(
        executor,
        {
          relayId: "relay-test",
          batchSize: 10,
          lockDurationMs: 30_000,
          pollIntervalMs: 1,

          sleep: async () => {
            return Promise.resolve();
          },

          onError: (error) => {
            observedErrors.push(error);
          },

          onResult: () => {
            abortController.abort();
          },
        },
      );

    await runner.run(
      abortController.signal,
    );

    assert.equal(
      executor.inputs.length,
      2,
    );

    assert.equal(
      observedErrors.length,
      1,
    );

    assert.match(
      String(observedErrors[0]),
      /Injected batch failure/,
    );
  },
);

test(
  "an already aborted runner performs no work",
  async () => {
    const executor =
      new FakeBatchExecutor();

    const abortController =
      new AbortController();

    abortController.abort();

    const runner =
      new OutboxRelayRunner(
        executor,
        {
          relayId: "relay-test",
          batchSize: 10,
          lockDurationMs: 30_000,
          pollIntervalMs: 1,
        },
      );

    await runner.run(
      abortController.signal,
    );

    assert.equal(
      executor.inputs.length,
      0,
    );
  },
);
