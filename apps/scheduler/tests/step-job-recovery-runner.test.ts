import assert from "node:assert/strict";
import test from "node:test";

import type {
  ReconstructStepJobsInput,
  ReconstructStepJobsResult,
} from "@mediapilot/application";

import {
  StepJobRecoveryRunner,
  type StepJobRecoveryExecutor,
} from "../src/index.js";

class FakeRecoveryExecutor
  implements StepJobRecoveryExecutor {
  public readonly inputs:
    ReconstructStepJobsInput[] = [];

  public results:
    ReconstructStepJobsResult[] = [];

  public errors:
    unknown[] = [];

  public async execute(
    input: ReconstructStepJobsInput,
  ): Promise<ReconstructStepJobsResult> {
    this.inputs.push(input);

    const error =
      this.errors.shift();

    if (error !== undefined) {
      throw error;
    }

    return (
      this.results.shift() ?? {
        selectedCount: 0,
        publishedCount: 0,
        deferredCount: 0,
        failedCount: 0,
      }
    );
  }
}

test(
  "recovery runs immediately and then periodically",
  async () => {
    const executor =
      new FakeRecoveryExecutor();

    executor.results = [
      {
        selectedCount: 1,
        publishedCount: 1,
        deferredCount: 0,
        failedCount: 0,
      },
      {
        selectedCount: 0,
        publishedCount: 0,
        deferredCount: 0,
        failedCount: 0,
      },
    ];

    const firstNow =
      new Date(
        "2026-07-21T10:00:00.000Z",
      );

    const secondNow =
      new Date(
        "2026-07-21T10:00:05.000Z",
      );

    const dates = [
      firstNow,
      secondNow,
    ];

    const sleepDurations:
      number[] = [];

    const observedResults:
      ReconstructStepJobsResult[] = [];

    const abortController =
      new AbortController();

    const runner =
      new StepJobRecoveryRunner(
        executor,
        {
          batchSize: 25,
          pollIntervalMs: 5_000,

          now: () => {
            const date =
              dates.shift();

            if (!date) {
              throw new Error(
                "Unexpected clock read",
              );
            }

            return date;
          },

          sleep: async (
            durationMs,
          ) => {
            sleepDurations.push(
              durationMs,
            );
          },

          onResult: (result) => {
            observedResults.push(
              result,
            );

            if (
              observedResults.length === 2
            ) {
              abortController.abort();
            }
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
          batchSize: 25,
          now: firstNow,
        },
        {
          batchSize: 25,
          now: secondNow,
        },
      ],
    );

    assert.deepEqual(
      sleepDurations,
      [5_000],
    );

    assert.deepEqual(
      observedResults,
      [
        {
          selectedCount: 1,
          publishedCount: 1,
          deferredCount: 0,
          failedCount: 0,
        },
        {
          selectedCount: 0,
          publishedCount: 0,
          deferredCount: 0,
          failedCount: 0,
        },
      ],
    );
  },
);

test(
  "a recovery error is reported and the runner continues",
  async () => {
    const executor =
      new FakeRecoveryExecutor();

    executor.errors = [
      new Error(
        "Injected Redis failure",
      ),
    ];

    executor.results = [
      {
        selectedCount: 1,
        publishedCount: 1,
        deferredCount: 0,
        failedCount: 0,
      },
    ];

    const observedErrors:
      unknown[] = [];

    const abortController =
      new AbortController();

    const runner =
      new StepJobRecoveryRunner(
        executor,
        {
          batchSize: 10,
          pollIntervalMs: 1,

          now: () =>
            new Date(
              "2026-07-21T10:00:00.000Z",
            ),

          sleep: async () => {
            return Promise.resolve();
          },

          onError: (error) => {
            observedErrors.push(
              error,
            );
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
      String(
        observedErrors[0],
      ),
      /Injected Redis failure/,
    );
  },
);

test(
  "an already aborted recovery runner performs no work",
  async () => {
    const executor =
      new FakeRecoveryExecutor();

    const abortController =
      new AbortController();

    abortController.abort();

    const runner =
      new StepJobRecoveryRunner(
        executor,
        {
          batchSize: 10,
          pollIntervalMs: 5_000,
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
